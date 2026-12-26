/* The OS-facing half of the typed-array/Buffer runtime: fs Buffer reads/
 * writes (scr_lib.c's throw formatting), the fs/promises bytes form
 * (scr_async.c's settled-promise minting), crypto.randomBytes, and the
 * process stream Buffer writes. Split from scr_bytes.c so the pure bytes
 * core links without the lib/async runtimes (the runtime unit tests link
 * exact source lists). */
#include "scr_runtime.h"
#include "scr_winfs.h" /* scr_sys_open / scr_sys_fopen: UTF-8 paths over the wide APIs on Windows */

#include <errno.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#ifdef _WIN32
#include <io.h>
#else
#include <unistd.h>
#endif
#ifdef __APPLE__
#include <sys/stat.h> /* lchmod(2) — the fs.lchmodSync ladder's real tail */
#endif

void scr_bytes_io_oom(void) {
  scr_trap("scriptc: out of memory\n");
}

/* ── fs (the Buffer forms of scr_lib.c's utf8 pair) ────────────────────── */

ScrBytes *scr_fs_read_file_bytes(ScrStr *path) {
  FILE *f = scr_sys_fopen(path->data, "rb");
  if (!f) {
    scr_fs_throw(errno, "open", path);
    return NULL;
  }
  size_t cap = 4096, len = 0;
  uint8_t *buf = malloc(cap);
  if (!buf) scr_bytes_io_oom();
  for (;;) {
    if (cap - len < 2048) {
      cap *= 2;
      uint8_t *grown = realloc(buf, cap);
      if (!grown) scr_bytes_io_oom();
      buf = grown;
    }
    size_t n = fread(buf + len, 1, cap - len, f);
    len += n;
    if (n == 0) break;
  }
  if (ferror(f)) {
    int e = errno;
    fclose(f);
    free(buf);
    scr_fs_throw(e, "read", NULL); /* a failed read(2) names no path in Node */
    return NULL;
  }
  fclose(f);
  ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)len);
  memcpy(b->data, buf, len);
  free(buf);
  return scr_bytes_stamp_buffer(b); /* Node: readFileSync without an encoding answers a Buffer */
}

/* Canonical lower-case spelling of a Buffer encoding name (Node's alias
 * set, case-insensitive), or NULL when it names none. */
static const char *scr_fs_enc_canon(const ScrStr *e) {
  char lo[16];
  if (e->len == 0 || e->len >= sizeof lo) return NULL;
  for (size_t i = 0; i < e->len; i++) {
    char c = e->data[i];
    lo[i] = (c >= 'A' && c <= 'Z') ? (char)(c + 32) : c;
  }
  lo[e->len] = 0;
  if (!strcmp(lo, "utf8") || !strcmp(lo, "utf-8")) return "utf8";
  if (!strcmp(lo, "ucs2") || !strcmp(lo, "ucs-2") || !strcmp(lo, "utf16le") || !strcmp(lo, "utf-16le")) return "utf16le";
  if (!strcmp(lo, "latin1") || !strcmp(lo, "binary")) return "latin1";
  if (!strcmp(lo, "ascii")) return "ascii";
  if (!strcmp(lo, "hex")) return "hex";
  if (!strcmp(lo, "base64")) return "base64";
  if (!strcmp(lo, "base64url")) return "base64url";
  return NULL;
}

/* readFileSync's runtime-encoding form (a JS helper's untyped `enc`
 * parameter — test/common fixtures.js): undefined/null answer a Buffer,
 * utf8 answers a string, Node's other real encodings meet the loud
 * not-supported ladder, unknown names throw ERR_UNKNOWN_ENCODING, and an
 * options object dispatches on its `encoding` member (Node's form). +1
 * dyn value, or NULL with the exception pending. */
ScrDyn *scr_fs_read_file_sync_dyn(ScrStr *path, const ScrDyn *enc) {
  if (enc->kind == SCR_DYN_OBJ) {
    ScrDyn *ev = scr_dyn_obj_get((ScrDyn *)enc, "encoding", 8); /* borrowed */
    return scr_fs_read_file_sync_dyn(path, ev ? ev : scr_dyn_undefined());
  }
  if (enc->kind == SCR_DYN_UNDEF || enc->kind == SCR_DYN_NULL) {
    ScrBytes *b = scr_fs_read_file_bytes(path);
    if (!b) return NULL;
    ScrDyn *d = scr_dyn_new_buffer_copy(b);
    scr_bytes_release(b);
    return d;
  }
  if (enc->kind == SCR_DYN_STR) {
    const ScrStr *e = enc->v.str;
    if ((e->len == 4 && memcmp(e->data, "utf8", 4) == 0) ||
        (e->len == 5 && memcmp(e->data, "utf-8", 5) == 0)) {
      ScrStr *text = scr_fs_read_file(path);
      if (!text) return NULL;
      ScrDyn *d = scr_dyn_new_str(text);
      scr_str_release(text);
      return d;
    }
    const char *canon = scr_fs_enc_canon(e);
    if (canon != NULL) {
      /* Node decodes the file's bytes with buffer.toString(encoding). */
      ScrBytes *b = scr_fs_read_file_bytes(path);
      if (!b) return NULL;
      ScrStr *name = scr_str_new(canon, strlen(canon));
      ScrStr *text = scr_bytes_to_str(b, name);
      scr_str_release(name);
      scr_bytes_release(b);
      ScrDyn *d = scr_dyn_new_str(text);
      scr_str_release(text);
      return d;
    }
    char msg[128];
    int n = snprintf(msg, sizeof msg, "Unknown encoding: %.*s",
                     (int)(e->len < 64 ? e->len : 64), e->data);
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_UNKNOWN_ENCODING");
    return NULL;
  }
  {
    /* Kind rendering stays local: scr_dyn_specific_type lives in the
     * net/emitter-gated handle unit and this one links with bare fs. */
    const char *msg = "The \"options\" argument must be of type string or an instance of Object";
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, strlen(msg), "ERR_INVALID_ARG_TYPE");
    return NULL;
  }
}

void scr_fs_write_file_bytes(ScrStr *path, const ScrBytes *data) {
  FILE *f = scr_sys_fopen(path->data, "wb");
  if (!f) {
    scr_fs_throw(errno, "open", path);
    return;
  }
  size_t n = data->len * scr_bytes_elem_size(data->elem);
  if (n > 0 && fwrite(data->data, 1, n, f) != n) {
    int e = errno;
    fclose(f);
    scr_fs_throw(e, "write", path);
    return;
  }
  if (fclose(f) != 0) scr_fs_throw(errno, "close", path);
}

ScrPromise *scr_fsp_read_file_bytes(ScrStr *path) {
  ScrBytes *b = scr_fs_read_file_bytes(path);
  return scr_promise_settled_ref(b, &scr_bytes_retain_v, &scr_bytes_release_v, NULL);
}

/* ── crypto.randomBytes → a real Buffer ────────────────────────────────── */

ScrBytes *scr_crypto_random_bytes(double n) {
  if (!(n >= 0 && n <= 2147483647)) {
    char num[32];
    size_t numlen = scr_f64_to_str(n, num);
    char msg[128];
    int mlen = snprintf(
        msg, sizeof msg,
        "The value of \"size\" is out of range. It must be >= 0 && <= 2147483647. Received %.*s",
        (int)numlen, num);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)mlen, "ERR_OUT_OF_RANGE");
    return NULL;
  }
  ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, n);
  if (b->len > 0) arc4random_buf(b->data, b->len);
  return scr_bytes_stamp_buffer(b); /* Node: randomBytes answers a Buffer */
}

/* crypto.randomFillSync(buf[, offset[, size]]): fills the range and answers
 * the SAME buffer (+1). Node's validators in Node's order (offset, size, then
 * the sum), as scr_random_fill.c's callback twin has them. */
ScrBytes *scr_crypto_random_fill_sync(ScrBytes *b, double offset, double size,
                                      bool has_size) {
  char recv[48];
  char msg[176];
  const char *name = NULL;
  double bad = 0, maxv = 0;
  const double maxoff = (double)b->len;
  if (!(offset >= 0 && offset <= maxoff)) {
    name = "offset", bad = offset, maxv = maxoff;
  } else {
    if (!has_size) size = maxoff - (double)(size_t)offset;
    if (!(size >= 0 && size <= 2147483647)) name = "size", bad = size, maxv = 2147483647;
  }
  if (name != NULL) {
    size_t rn = scr_num_received(bad, recv);
    int mlen = snprintf(msg, sizeof msg,
                        "The value of \"%s\" is out of range. It must be >= 0 && <= %.0f. Received %.*s",
                        name, maxv, (int)rn, recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)mlen, "ERR_OUT_OF_RANGE");
    return NULL;
  }
  if (size + offset > maxoff) {
    size_t rn = scr_num_received(size + offset, recv);
    int mlen = snprintf(msg, sizeof msg,
                        "The value of \"size + offset\" is out of range. It must be <= %.0f. Received %.*s",
                        maxoff, (int)rn, recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)mlen, "ERR_OUT_OF_RANGE");
    return NULL;
  }
  size_t off = (size_t)offset;
  size_t len = (size_t)size;
  if (off + len > b->len) len = b->len - off; /* belt: the sum was checked */
  if (len > 0) arc4random_buf(b->data + off, len);
  return scr_bytes_retain(b);
}

/* randomFillSync into a buffer reached through an untyped value: the SAME payload is filled (the dyn box holds a
 * reference, never a copy) and the same value is answered. +1, or NULL with the exception pending. */
ScrDyn *scr_crypto_random_fill_dyn(ScrDyn *buf, double offset, double size, bool has_size) {
  if (buf->kind != SCR_DYN_BYTES && buf->kind != SCR_DYN_ARRBUF) {
    scr_dyn_arg_type_fail("buf", "an instance of ArrayBuffer or ArrayBufferView", buf);
    return NULL;
  }
  ScrBytes *out = scr_crypto_random_fill_sync(buf->v.bytes, offset, size, has_size);
  if (out == NULL) return NULL;
  scr_bytes_release(out);
  return scr_dyn_retain(buf);
}

/* ── process.stdout/stderr.write(buf) ──────────────────────────────────── */

bool scr_process_stdout_write_bytes(const ScrBytes *b) {
  scr_stdio_write(1, b->data, b->len * scr_bytes_elem_size(b->elem));
  return true;
}

bool scr_process_stderr_write_bytes(const ScrBytes *b) {
  scr_stdio_write(2, b->data, b->len * scr_bytes_elem_size(b->elem));
  return true;
}

/* ── the checked-dynamic Buffer compare/equals validators ──────────────
 * Node's argument ladders for buf.equals / buf.compare / Buffer.compare
 * over dyn-boxed arguments (the invalid-input probes: string needles,
 * '0' offsets, null/object range args). A well-typed dyn still computes
 * the real answer — validation, not a constant fence. */

/* A bytes payload or the API's own ERR_INVALID_ARG_TYPE (borrowed). */
static ScrBytes *scr_bytes_chk_u8(const ScrDyn *d, const char *argname) {
  if (d->kind != SCR_DYN_BYTES) {
    scr_dyn_arg_type_fail(argname, "an instance of Buffer or Uint8Array", d);
    return NULL;
  }
  return d->v.bytes;
}

double scr_buffer_compare_chk(const ScrDyn *a, const ScrDyn *b) {
  ScrBytes *b1 = scr_bytes_chk_u8(a, "buf1");
  if (!b1) return 0;
  ScrBytes *b2 = scr_bytes_chk_u8(b, "buf2");
  if (!b2) return 0;
  return scr_bytes_compare(b1, b2, 0, 0, 0, 0, 0);
}

bool scr_bytes_equals_chk(const ScrBytes *recv, const ScrDyn *other) {
  ScrBytes *o = scr_bytes_chk_u8(other, "otherBuffer");
  if (!o) return false;
  return scr_bytes_equals(recv, o);
}

/* One offset slot: undefined takes the Node default, non-numbers throw
 * ERR_INVALID_ARG_TYPE "of type number", numbers run validateOffset. */
static bool scr_bytes_chk_off(const ScrDyn *d, const char *name, double max,
                              double dflt, double *out) {
  if (d->kind == SCR_DYN_UNDEF) {
    *out = dflt;
    return true;
  }
  if (d->kind != SCR_DYN_NUM) {
    scr_dyn_arg_type_fail(name, "of type number", d);
    return false;
  }
  *out = d->v.num;
  return scr_bytes_validate_off(name, *out, max);
}

double scr_bytes_compare_chk(const ScrBytes *src, const ScrDyn *target,
                             const ScrDyn *ts, const ScrDyn *te,
                             const ScrDyn *ss, const ScrDyn *se) {
  ScrBytes *t = scr_bytes_chk_u8(target, "target");
  if (!t) return 0;
  double tsv, tev, ssv, sev;
  if (!scr_bytes_chk_off(ts, "targetStart", 9007199254740991.0, 0, &tsv)) return 0;
  if (!scr_bytes_chk_off(te, "targetEnd", (double)t->len, (double)t->len, &tev)) return 0;
  if (!scr_bytes_chk_off(ss, "sourceStart", 9007199254740991.0, 0, &ssv)) return 0;
  if (!scr_bytes_chk_off(se, "sourceEnd", (double)src->len, (double)src->len, &sev)) return 0;
  /* Every slot validated or defaulted above; nargs 4 revalidates the
   * now-known-good numbers (a no-op) and keeps one comparison core. */
  return scr_bytes_compare(src, t, 4, tsv, tev, ssv, sev);
}

/* new Buffer(number, encoding) — the deprecated ctor's string arm with a
 * non-string first argument: Node's exact ERR_INVALID_ARG_TYPE (the
 * throwing path never fires DEP0005, so compiled silence matches). */
ScrBytes *scr_buffer_new_string_fail(const ScrDyn *got) {
  scr_dyn_arg_type_fail("string", "of type string", got);
  return NULL;
}

/* fs._toUnixTimestamp — the seconds coercion the utimes family runs on
 * its time arguments (fs.js's toUnixTimestamp, underscore-exported):
 * numeric STRINGS pass ToNumber's loose-equality gate (+time == time —
 * whitespace-only strings answer 0), finite numbers pass (negatives
 * answer now/1000, Node's "past times" shape), everything else throws
 * Node's exact ERR_INVALID_ARG_TYPE. Borrowed; the throw is pending on
 * the dummy 0 return. */
double scr_fs_to_unix_timestamp(const ScrDyn *t) {
  if (t->kind == SCR_DYN_STR) {
    double n = scr_string_to_number(t->v.str);
    /* +time == time: NaN fails; every parsed number loosely equals its
     * own source string by construction of ToNumber. */
    if (n == n) return n;
  }
  if (t->kind == SCR_DYN_NUM && isfinite(t->v.num)) {
    if (t->v.num < 0) {
      struct timespec ts;
      clock_gettime(CLOCK_REALTIME, &ts);
      return ((double)ts.tv_sec * 1000.0 + (double)ts.tv_nsec / 1e6) / 1000.0;
    }
    return t->v.num;
  }
  scr_dyn_arg_type_fail("time", "an instance of Date or an Time in seconds", t);
  return 0;
}

/* ── the fs argument-validation ladders (checked-dynamic lane) ─────────
 * Each fs.*Chk libCall replicates its API's Node-order validation over
 * dyn values and throws Node's exact typed errors; when every validation
 * passes, the honest tail runs — the real operation where one exists
 * (mkdtempSync, lchmodSync on macOS), the compiler-rendered SC2020 fence
 * otherwise (scr_throw_lowering_fence). All arguments borrowed. */

bool scr_fs_dyn_absent(const ScrDyn *v) {
  return v->kind == SCR_DYN_UNDEF || v->kind == SCR_DYN_NULL;
}

static bool scr_fs_str_is(const ScrStr *s, const char *lit) {
  size_t n = strlen(lit);
  return s->len == n && memcmp(s->data, lit, n) == 0;
}

/* Node's maybeCallback/validateFunction over a callback slot. */
bool scr_fs_cb_chk(const ScrDyn *cb, const char *name) {
  if (cb->kind == SCR_DYN_FUNC) return true;
  scr_dyn_arg_type_fail(name, "of type function", cb);
  return false;
}

/* getValidatedPath: strings and Buffers pass (URL instances never reach
 * these ladders — the checked-dynamic tree has no URL kind here, and Node would accept
 * only file: URLs anyway). */
bool scr_fs_path_chk(const ScrDyn *p, const char *name) {
  if (p->kind == SCR_DYN_STR || p->kind == SCR_DYN_BYTES) return true;
  scr_dyn_arg_type_fail(name, "of type string or an instance of Buffer or URL", p);
  return false;
}

/* assertEncoding over an options slot (a bare encoding string or an
 * options record's `encoding` member): Node throws ERR_INVALID_ARG_VALUE
 * for any truthy value Buffer.isEncoding rejects. */
bool scr_fs_encoding_chk(const ScrDyn *opts) {
  const ScrDyn *enc = opts;
  if (opts->kind == SCR_DYN_OBJ) {
    enc = scr_dyn_obj_get(opts, "encoding", 8);
    if (enc == NULL) return true;
  }
  if (scr_fs_dyn_absent(enc)) return true;
  if (enc->kind == SCR_DYN_STR) {
    if (enc->v.str->len == 0) return true; /* falsy: assertEncoding's `encoding &&` gate */
    if (scr_fs_str_is(enc->v.str, "buffer")) return true; /* getOptions skips assertEncoding for 'buffer' */
    if (scr_bytes_is_encoding(enc->v.str)) return true;
  }
  if (enc->kind == SCR_DYN_BOOL && !enc->v.b) return true;
  if (enc->kind == SCR_DYN_NUM && enc->v.num == 0) return true;
  scr_dyn_arg_value_fail("encoding", "is invalid encoding", enc);
  return false;
}

/* parseFileMode: integers 0..2^32-1 pass, octal strings parse, and the
 * rest throw Node's exact ladder (validateUint32's wording). */

/* fs.exists(path, cb) — the REAL deprecated-API shape: the callback
 * validates synchronously (Node's one throwing arm), and the answer
 * arrives asynchronously through it — string/Buffer paths run the
 * existsSync probe at fire time, every other path kind answers `false`
 * (Node swallows getValidatedPath failures there). The loop-held timer
 * matches Node's I/O-completion timing closely enough for the
 * sequential CLI corpus. */
#ifndef SCR_LIB
static void scr_fs_exists_fire(ScrClosure *self) {
  ScrDyn *path = scr_box_get_ref(self->caps[0]); /* +1 */
  ScrDyn *cb = scr_box_get_ref(self->caps[1]);   /* +1 */
  bool ans = false;
  if (path->kind == SCR_DYN_STR) {
    ScrStr *p = scr_str_retain(path->v.str);
    ans = scr_fs_exists(p);
    scr_str_release(p);
  } else if (path->kind == SCR_DYN_BYTES) {
    ScrStr *p = scr_str_new((const char *)path->v.bytes->data, path->v.bytes->len);
    ans = scr_fs_exists(p);
    scr_str_release(p);
  }
  ScrDyn *arg = scr_dyn_new_bool(ans);
  ScrDyn *r = scr_dyn_call(cb, &arg, 1, "the fs.exists callback");
  scr_dyn_release(arg);
  scr_dyn_release(r);
  scr_dyn_release(path);
  scr_dyn_release(cb);
}
#endif

ScrDyn *scr_fs_exists_async(const ScrDyn *path, const ScrDyn *cb) {
  if (!scr_fs_cb_chk(cb, "cb")) return NULL;
  if (path->kind != SCR_DYN_STR && path->kind != SCR_DYN_BYTES) {
    /* Node's wart, kept exactly: a path getValidatedPath rejects answers
     * false through the callback SYNCHRONOUSLY (`return callback(false)`
     * in lib/fs.js exists). */
    ScrDyn *arg = scr_dyn_new_bool(false);
    ScrDyn *r = scr_dyn_call(cb, &arg, 1, "the fs.exists callback");
    scr_dyn_release(arg);
    scr_dyn_release(r);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_retain(scr_dyn_undefined());
  }
#ifdef SCR_LIB
  /* Library links exclude the event-loop unit, and the compile-time scan
   * refuses the fs.exists surface (SC4005's family) — this arm exists
   * only so the TU links without scr_async. Unreachable by construction. */
  scr_trap("scriptc: internal error: fs.exists async fire reached in a library build — please report this");
  return NULL;
#else
  ScrClosure *clo = scr_closure_new((void *)scr_fs_exists_fire, 2);
  clo->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, NULL);
  scr_box_set_ref(clo->caps[0], scr_dyn_retain((ScrDyn *)path));
  clo->caps[1] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, NULL);
  scr_box_set_ref(clo->caps[1], scr_dyn_retain((ScrDyn *)cb));
  scr_set_timeout(clo, 0);
  return scr_dyn_retain(scr_dyn_undefined());
#endif
}

/* fs.read(fd, buffer, offset, length, position, cb) — the full argument
 * ladder in Node's order (buffer, fd, offset, length, position); the
 * async read fences. Bounds follow lib/fs.js read(): offset within the
 * buffer, length within buffer - offset. */
bool scr_fs_int_range_chk(const ScrDyn *v, const char *name, double min, double max,
                        const char *range) {
  if (v->kind != SCR_DYN_NUM) {
    scr_dyn_arg_type_fail(name, "of type number", v);
    return false;
  }
  double n = v->v.num;
  char recv[48], msg[192];
  if (!(isfinite(n) && trunc(n) == n)) {
    scr_num_received(n, recv);
    int len = snprintf(msg, sizeof msg,
                       "The value of \"%s\" is out of range. It must be an integer. Received %s",
                       name, recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  if (n < min || n > max) {
    scr_num_received(n, recv);
    int len = snprintf(msg, sizeof msg,
                       "The value of \"%s\" is out of range. It must be %s. Received %s",
                       name, range, recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  return true;
}

/* createReadStream/createWriteStream(path, options?): getOptions'
 * assertEncoding, the fd member's FileHandle-or-integer contract when
 * present, the path contract otherwise; the stream machinery fences. */
void scr_fs_stream_opts_chk(const ScrDyn *path, const ScrDyn *opts, const ScrStr *fence) {
  if (!scr_fs_encoding_chk(opts)) return;
  const ScrDyn *fd = opts->kind == SCR_DYN_OBJ ? scr_dyn_obj_get(opts, "fd", 2) : NULL;
  if (fd != NULL && !scr_fs_dyn_absent(fd)) {
    if (fd->kind != SCR_DYN_NUM) {
      scr_dyn_prop_type_fail("options.fd", "of type number or an instance of FileHandle", fd);
      return;
    }
    if (!scr_fs_int_range_chk(fd, "fd", 0, 2147483647.0, ">= 0 && <= 2147483647")) return;
  } else if (!scr_fs_path_chk(path, "path")) {
    return;
  }
  scr_throw_lowering_fence(fence);
}

/* ── crypto.randomInt(min, max) ───────────────────────────────────────────
 * A uniform integer in [min, max). Node's contract: both bounds must be
 * safe integers, max must exceed min, and the RANGE is capped at 2^48 --
 * the errors below carry its exact messages and codes.
 *
 * Uniformity comes from REJECTION SAMPLING, not modulo: `random % range`
 * over-weights the low residues whenever range does not divide the draw
 * space. Six bytes (the 2^48 cap) are drawn per attempt and the draw is
 * discarded when it lands past the largest exact multiple of range,
 * which leaves every value equally likely. Expected attempts stay under
 * two for any admissible range. */
bool scr_crypto_random_int_check(double min, double max, uint64_t *range_out) {
  const double SAFE = 9007199254740991.0; /* 2^53 - 1 */
  char num[32];
  char msg[192];
  if (!(min >= -SAFE && min <= SAFE && min == (double)(long long)min)) {
    size_t numlen = scr_f64_to_str(min, num);
    int mlen = snprintf(msg, sizeof msg,
                        "The value of \"min\" is out of range. It must be a safe integer. Received %.*s",
                        (int)numlen, num);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)mlen, "ERR_OUT_OF_RANGE");
    return false;
  }
  if (!(max >= -SAFE && max <= SAFE && max == (double)(long long)max)) {
    size_t numlen = scr_f64_to_str(max, num);
    int mlen = snprintf(msg, sizeof msg,
                        "The value of \"max\" is out of range. It must be a safe integer. Received %.*s",
                        (int)numlen, num);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)mlen, "ERR_OUT_OF_RANGE");
    return false;
  }
  if (!(max > min)) {
    size_t numlen = scr_f64_to_str(max, num);
    char minbuf[32];
    size_t minlen = scr_f64_to_str(min, minbuf);
    int mlen = snprintf(
        msg, sizeof msg,
        "The value of \"max\" is out of range. It must be greater than the value of \"min\" (%.*s). Received %.*s",
        (int)minlen, minbuf, (int)numlen, num);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)mlen, "ERR_OUT_OF_RANGE");
    return false;
  }
  double range = max - min;
  if (range > 281474976710655.0) { /* 2^48 - 1, Node's cap on max - min */
    size_t numlen = scr_f64_to_str(range, num);
    int mlen = snprintf(msg, sizeof msg,
                        "The value of \"max - min\" is out of range. It must be <= 281474976710655. Received %.*s",
                        (int)numlen, num);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)mlen, "ERR_OUT_OF_RANGE");
    return false;
  }
  *range_out = (uint64_t)range;
  return true;
}

/* The draw half, PURE (the worker pool runs it off the main thread): no
 * runtime object is touched, only arc4random_buf. */
double scr_crypto_random_int_draw(double min, uint64_t r) {
  /* The largest multiple of r that fits in 2^48; draws at or past it are
   * discarded so no residue is favored. */
  const uint64_t SPACE = (uint64_t)1 << 48;
  uint64_t limit = SPACE - (SPACE % r);
  for (;;) {
    uint8_t buf[6];
    arc4random_buf(buf, sizeof buf);
    uint64_t draw = 0;
    for (size_t i = 0; i < sizeof buf; i++) draw = (draw << 8) | buf[i];
    if (draw < limit) return min + (double)(draw % r);
  }
}

double scr_crypto_random_int(double min, double max) {
  uint64_t r;
  if (!scr_crypto_random_int_check(min, max, &r)) return 0;
  return scr_crypto_random_int_draw(min, r);
}

/* ── crypto.pbkdf2 (HMAC-SHA256 only) ─────────────────────────────────────
 * PBKDF2 per RFC 8018 over the one-shot HMAC the island bridge already
 * provides:
 *
 *   DK   = T(1) || T(2) || ... , truncated to keylen
 *   T(i) = U(1) ^ U(2) ^ ... ^ U(c)
 *   U(1) = HMAC(password, salt || INT32BE(i))
 *   U(j) = HMAC(password, U(j-1))
 *
 * The block counter is one-based and big-endian, which is what makes a
 * derivation reproducible across implementations -- get either wrong and
 * the output is still random-looking, so the differential test against
 * Node is the real check here.
 *
 * sha256 only: it is the digest zapo-shaped callers ask for, and the
 * frontend fences every other name rather than silently deriving with
 * the wrong PRF. Node's argument errors (negative or over-large keylen,
 * non-positive iterations) throw catchably. */
bool scr_crypto_pbkdf2_sha256_check(double iterations, double keylen) {
  char num[32];
  char msg[160];
  if (!(iterations >= 1) || iterations > 2147483647.0 || iterations != (double)(long long)iterations) {
    size_t numlen = scr_f64_to_str(iterations, num);
    int mlen = snprintf(msg, sizeof msg,
                        "The value of \"iterations\" is out of range. It must be >= 1 && <= 2147483647. Received %.*s",
                        (int)numlen, num);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)mlen, "ERR_OUT_OF_RANGE");
    return false;
  }
  /* Node (OpenSSL) refuses a ZERO key length outright -- not a range
   * error but a bare "Deriving bits failed" -- so the empty-derivation
   * case throws rather than answering an empty buffer. */
  if (keylen == 0) {
    static const char zmsg[] = "Deriving bits failed";
    scr_throw_error_msg(SCR_ERR_ERROR, zmsg, sizeof zmsg - 1);
    return false;
  }
  if (!(keylen >= 0) || keylen > 2147483647.0 || keylen != (double)(long long)keylen) {
    size_t numlen = scr_f64_to_str(keylen, num);
    int mlen = snprintf(msg, sizeof msg,
                        "The value of \"keylen\" is out of range. It must be >= 0 && <= 2147483647. Received %.*s",
                        (int)numlen, num);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)mlen, "ERR_OUT_OF_RANGE");
    return false;
  }
  return true;
}

/* The derivation, PURE: raw pointers in, `want` bytes out, nothing of the
 * runtime touched, so the worker pool can run it. False only when the
 * scratch block cannot be allocated. */
bool scr_crypto_pbkdf2_sha256_fill(const uint8_t *password, size_t pwlen, const uint8_t *salt, size_t saltlen,
                                   unsigned long iters, uint8_t *out, size_t want) {
  const size_t HLEN = 32;
  /* salt || INT32BE(block) — reused across blocks, the counter rewritten. */
  unsigned char *block = malloc(saltlen + 4);
  if (!block) return false;
  memcpy(block, salt, saltlen);
  unsigned char u[32];
  unsigned char t[32];
  size_t done = 0;
  for (uint32_t i = 1; done < want; i++) {
    block[saltlen] = (unsigned char)(i >> 24);
    block[saltlen + 1] = (unsigned char)(i >> 16);
    block[saltlen + 2] = (unsigned char)(i >> 8);
    block[saltlen + 3] = (unsigned char)i;
    scr_crypto_hmac_raw("sha256", password, pwlen, block, saltlen + 4, u);
    memcpy(t, u, HLEN);
    for (unsigned long j = 1; j < iters; j++) {
      scr_crypto_hmac_raw("sha256", password, pwlen, u, HLEN, u);
      for (size_t k = 0; k < HLEN; k++) t[k] ^= u[k];
    }
    size_t take = want - done < HLEN ? want - done : HLEN;
    memcpy(out + done, t, take);
    done += take;
  }
  free(block);
  return true;
}

ScrBytes *scr_crypto_pbkdf2_sha256(const ScrBytes *password, const ScrBytes *salt,
                                   double iterations, double keylen) {
  if (!scr_crypto_pbkdf2_sha256_check(iterations, keylen)) return NULL;
  ScrBytes *out = scr_bytes_new(SCR_BYTES_U8, keylen);
  if (!scr_crypto_pbkdf2_sha256_fill(password->data, password->len, salt->data, salt->len,
                                     (unsigned long)iterations, out->data, (size_t)keylen)) {
    scr_bytes_io_oom();
  }
  return scr_bytes_stamp_buffer(out); /* Node: pbkdf2Sync answers a Buffer */
}

/* ── crypto.hkdfSync (HMAC-SHA256 only) ───────────────────────────────────
 * HKDF per RFC 5869, over the same one-shot HMAC pbkdf2 above uses:
 *
 *   PRK  = HMAC(salt, IKM)                        extract -- salt is the KEY
 *   T(0) = <empty>
 *   T(i) = HMAC(PRK, T(i-1) || info || byte(i))   expand -- i is ONE-based
 *   OKM  = T(1) || T(2) || ... truncated to keylen
 *
 * The salt-is-the-key inversion in extract is the step that answers
 * plausible garbage rather than an error when it is wrong, so RFC 5869's
 * A.1 vector rides in the corpus beside the Node differential.
 *
 * The result is the OPAQUE bytes flavor, because Node answers an
 * ArrayBuffer -- a value whose one use here is the view a Uint8Array
 * constructor takes over it.
 *
 * sha256 only, for pbkdf2's reason: the frontend fences every other digest
 * rather than deriving with the wrong PRF, and the one-shot HMAC's 64-byte
 * block is right for exactly the digests scr_crypto_digest_raw names.
 * Node's four refusals are reproduced in ITS order -- a non-integer length
 * (NaN and the infinities among them), an out-of-bounds one, a ZERO length
 * (OpenSSL's bare "Deriving bits failed", not a range error), and more than
 * 255*32 bytes. */
ScrBytes *scr_crypto_hkdf_sha256(const ScrBytes *ikm, const ScrBytes *salt,
                                 const ScrBytes *info, double keylen) {
  const size_t HLEN = 32;
  char num[32];
  char msg[160];
  if (!isfinite(keylen) || keylen != trunc(keylen)) {
    size_t numlen = scr_f64_to_str(keylen, num);
    int mlen = snprintf(msg, sizeof msg,
                        "The value of \"length\" is out of range. It must be an integer. Received %.*s",
                        (int)numlen, num);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)mlen, "ERR_OUT_OF_RANGE");
    return NULL;
  }
  if (keylen < 0 || keylen > 9007199254740991.0) {
    size_t numlen = scr_f64_to_str(keylen, num);
    int mlen = snprintf(msg, sizeof msg,
                        "The value of \"length\" is out of range. It must be >= 0 && <= 9007199254740991. Received %.*s",
                        (int)numlen, num);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)mlen, "ERR_OUT_OF_RANGE");
    return NULL;
  }
  if (keylen == 0) {
    static const char zmsg[] = "Deriving bits failed";
    scr_throw_error_msg(SCR_ERR_ERROR, zmsg, sizeof zmsg - 1);
    return NULL;
  }
  if (keylen > 255.0 * 32.0) {
    static const char kmsg[] = "Invalid key length";
    scr_throw_error_msg_code(SCR_ERR_RANGE, kmsg, sizeof kmsg - 1, "ERR_CRYPTO_INVALID_KEYLEN");
    return NULL;
  }
  unsigned char prk[32];
  if (scr_crypto_hmac_raw("sha256", salt->data, salt->len, ikm->data, ikm->len, prk) == 0) {
    return NULL;
  }
  size_t want = (size_t)keylen;
  ScrBytes *out = scr_bytes_new(SCR_BYTES_BUF, keylen);
  unsigned char t[32];
  size_t tlen = 0;
  size_t done = 0;
  unsigned char *feed = malloc(HLEN + info->len + 1);
  if (!feed) scr_bytes_io_oom();
  for (unsigned i = 1; done < want; i++) {
    size_t n = tlen;
    if (tlen) memcpy(feed, t, tlen);
    if (info->len) memcpy(feed + n, info->data, info->len);
    n += info->len;
    feed[n++] = (unsigned char)i;
    scr_crypto_hmac_raw("sha256", prk, HLEN, feed, n, t);
    tlen = HLEN;
    size_t take = want - done < HLEN ? want - done : HLEN;
    memcpy(out->data + done, t, take);
    done += take;
  }
  free(feed);
  return out;
}

/* crypto.timingSafeEqual(a, b) — constant-time byte equality. Two of its
 * properties are CONTRACTS rather than conveniences, and both are the
 * reason the function exists at all:
 *
 *  - A LENGTH MISMATCH THROWS. Node raises
 *    `RangeError [ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH]: Input buffers
 *    must have the same byte length`. Answering `false` instead would be
 *    the very leak this function is meant to prevent — a caller could
 *    learn a secret's length by timing or by result — so the mismatch is
 *    an error and not a data-dependent branch. Callers that want a
 *    boolean (zapo's uint8TimingSafeEqual) compare lengths themselves
 *    BEFORE calling, precisely because this one throws.
 *  - THE COMPARE DOES NOT SHORT-CIRCUIT. The accumulator visits every
 *    byte whatever it finds; `diff` is volatile so the loop cannot be
 *    recognised and turned back into an early-exit memcmp.
 *
 * Node compares BYTE length rather than element count (a Uint32Array of
 * 2 and a Uint8Array of 8 are comparable, and answer over the same
 * bytes), so the widths are folded here through scr_bytes_elem_size
 * instead of being restricted at the call site. Borrowed args; plain
 * bool; throws only for the mismatch. */
bool scr_crypto_timing_safe_equal(const ScrBytes *a, const ScrBytes *b) {
  size_t alen = a->len * scr_bytes_elem_size(a->elem);
  size_t blen = b->len * scr_bytes_elem_size(b->elem);
  if (alen != blen) {
    static const char msg[] = "Input buffers must have the same byte length";
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, sizeof msg - 1,
                             "ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH");
    return false;
  }
  volatile unsigned char diff = 0;
  for (size_t i = 0; i < alen; i++) {
    diff = (unsigned char)(diff | (unsigned char)(a->data[i] ^ b->data[i]));
  }
  return diff == 0;
}

