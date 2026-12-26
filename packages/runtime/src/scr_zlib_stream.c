/* node:zlib's streams: createInflate / createInflateRaw / createGunzip /
 * createUnzip / createDeflate / createDeflateRaw / createGzip.
 *
 * Every other zlib entry point in this tree is one-shot: hand it a
 * complete buffer, get a complete buffer back. That is the wrong shape
 * for a multi-megabyte payload, because the caller has to hold the whole
 * compressed member AND the whole result at once. The streaming form owns a
 * z_stream that SURVIVES between writes, so a deflate block split across a
 * chunk boundary resumes on the next chunk.
 *
 * The Transform machinery is scr_stream.c's, unmodified: this unit only
 * supplies the native option callbacks (transform / flush / destroy) and
 * hangs its state on the generic `ext` backing slot. That is why it is its
 * OWN translation unit rather than more of scr_zlib.c: a program whose only
 * zlib is gunzipSync must not owe the linker the whole stream engine.
 *
 * Timing follows Node's: a write hands the chunk to the codec and returns;
 * each codec round (at most one output block) runs on a later loop turn (the
 * immediate queue stands for Node's threadpool completion), pushes its
 * output as a view of the stream's current chunkSize buffer, and schedules
 * the next round while the output block filled up. So 'data' arrives after
 * the current tick, block boundaries are Node's, and reset()/close() from a
 * listener take effect between rounds. */
#include "scr_runtime.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <zlib.h>

/* Modes, in the order the lowering passes them. */
enum {
  ZS_INFLATE, ZS_INFLATE_RAW, ZS_GUNZIP, ZS_UNZIP,
  ZS_DEFLATE, ZS_DEFLATE_RAW, ZS_GZIP
};

#define ZS_GZIP_ID1 0x1f
#define ZS_DEFAULT_CHUNK 16384

/* One queued flush(): the zero-length chunk that carries it, and what it asks for. */
typedef struct {
  ScrBytes *chunk; /* +1 */
  int kind;
  bool params; /* flush issued by params(): switch level/strategy once it is through */
  int level, strategy;
} ScrZlibMark;

typedef struct ScrZlibStream {
  z_stream zs;
  int mode;
  bool live;      /* inflateInit2/deflateInit2 ran and no End yet */
  bool gzip_seen; /* unzip: the input began with the gzip magic */
  bool sniffed;
  bool reject_garbage;
  int level, mem_level, strategy, window_bits;
  int flush_default, finish_flush;
  uInt chunk_size;
  ScrBytes *out; /* +1: the current output block, filled from out_off */
  size_t out_off;
  double bytes_written;
  ScrBytes *dict; /* +1 or NULL */
  /* The write in flight (Writable delivers one at a time). */
  ScrBytes *job; /* +1 or NULL */
  int job_flush;
  bool job_final; /* the job is _flush's, completed through flush_done */
  bool job_fresh; /* next_in not yet pointed at the job */
  ScrZlibMark job_mark;
  bool has_job_mark;
  ScrZlibMark *marks;
  size_t nmarks, cap_marks;
} ScrZlibStream;

static bool zs_is_deflate(const ScrZlibStream *z) { return z->mode >= ZS_DEFLATE; }

static int zs_wbits(const ScrZlibStream *z) {
  switch (z->mode) {
  case ZS_INFLATE_RAW:
  case ZS_DEFLATE_RAW: return -z->window_bits;
  case ZS_GUNZIP:
  case ZS_GZIP: return z->window_bits + 16;
  case ZS_UNZIP: return z->window_bits + 32;
  default: return z->window_bits;
  }
}

static void zs_end(ScrZlibStream *z) {
  if (!z->live) return;
  if (zs_is_deflate(z)) deflateEnd(&z->zs);
  else inflateEnd(&z->zs);
  z->live = false;
}

/* The dictionary Node installs at init and again after reset(): every deflate mode but gzip, and raw inflate (zlib inflate asks
 * for it with Z_NEED_DICT). */
static int zs_set_dictionary(ScrZlibStream *z) {
  if (z->dict == NULL) return Z_OK;
  if (z->mode == ZS_DEFLATE || z->mode == ZS_DEFLATE_RAW) {
    return deflateSetDictionary(&z->zs, z->dict->data, (uInt)z->dict->len);
  }
  if (z->mode == ZS_INFLATE_RAW) return inflateSetDictionary(&z->zs, z->dict->data, (uInt)z->dict->len);
  return Z_OK;
}

static void scr_zlib_stream_drop(void *p) {
  ScrZlibStream *z = (ScrZlibStream *)p;
  if (z == NULL) return;
  zs_end(z);
  if (z->out) scr_bytes_release(z->out);
  if (z->dict) scr_bytes_release(z->dict);
  if (z->job) scr_bytes_release(z->job);
  if (z->has_job_mark) scr_bytes_release(z->job_mark.chunk);
  for (size_t i = 0; i < z->nmarks; i++) scr_bytes_release(z->marks[i].chunk);
  free(z->marks);
  free(z);
}

static const char *zs_code(int rc) {
  switch (rc) {
  case Z_OK: return "Z_OK";
  case Z_STREAM_END: return "Z_STREAM_END";
  case Z_NEED_DICT: return "Z_NEED_DICT";
  case Z_ERRNO: return "Z_ERRNO";
  case Z_STREAM_ERROR: return "Z_STREAM_ERROR";
  case Z_DATA_ERROR: return "Z_DATA_ERROR";
  case Z_MEM_ERROR: return "Z_MEM_ERROR";
  case Z_BUF_ERROR: return "Z_BUF_ERROR";
  default: return "Z_VERSION_ERROR";
  }
}

/* Node's zlib error: message, then errno and code own properties. The stream is destroyed with it and the write callback never
 * runs (Node's onerror path does not call back). */
static ScrError *zs_error(const char *code, int errnum, bool has_errno, const char *msg) {
  ScrStr *m = scr_str_new(msg, strlen(msg));
  ScrError *e = scr_error_new(SCR_ERR_ERROR, m);
  scr_str_release(m);
  if (has_errno) scr_error_set_errno(e, (double)errnum);
  scr_error_set_code(e, code);
  return e;
}

static void zs_fail(ScrStream *s, const char *code, int errnum, bool has_errno, const char *msg) {
  ScrError *e = zs_error(code, errnum, has_errno, msg);
  scr_stream_release(scr_stream_destroy(s, e));
  scr_error_release(e);
}

static void zs_codec_error(ScrStream *s, ScrZlibStream *z, int rc, const char *fallback) {
  zs_fail(s, zs_code(rc), rc, true, z->zs.msg != NULL ? z->zs.msg : fallback);
}

/* ── the codec round ──────────────────────────────────────────────────── */

static void zs_schedule(ScrStream *s);

static void zs_job_release(ScrZlibStream *z) {
  if (z->job) {
    scr_bytes_release(z->job);
    z->job = NULL;
  }
  if (z->has_job_mark) {
    scr_bytes_release(z->job_mark.chunk);
    z->has_job_mark = false;
  }
}

static void zs_complete(ScrStream *s, ScrZlibStream *z) {
  bool final = z->job_final;
  if (z->has_job_mark && z->job_mark.params && z->live) {
    z->level = z->job_mark.level;
    z->strategy = z->job_mark.strategy;
    if (zs_is_deflate(z)) deflateParams(&z->zs, z->level, z->strategy);
  }
  zs_job_release(z);
  if (final) scr_stream_flush_done(s, NULL, NULL, NULL);
  else scr_stream_transform_done(s, NULL, NULL, NULL);
}

/* One inflate() / deflate() call into the free part of the output block. */
static int zs_step(ScrZlibStream *z) {
  if (zs_is_deflate(z)) return deflate(&z->zs, z->job_flush);
  int rc = inflate(&z->zs, z->job_flush);
  if (rc == Z_NEED_DICT && z->dict != NULL) {
    rc = inflateSetDictionary(&z->zs, z->dict->data, (uInt)z->dict->len);
    if (rc == Z_OK) rc = inflate(&z->zs, z->job_flush);
    else if (rc == Z_DATA_ERROR) rc = Z_NEED_DICT;
  }
  return rc;
}

static void zs_round(ScrStream *s) {
  ScrZlibStream *z = (ScrZlibStream *)scr_stream_ext(s);
  if (z == NULL || z->job == NULL) return;
  if (scr_stream_prop(s, "destroyed") != 0 || !z->live) {
    zs_complete(s, z); /* Node: a destroyed stream's pending write still calls back */
    return;
  }
  if (z->job_fresh) {
    z->job_fresh = false;
    z->zs.next_in = (Bytef *)z->job->data;
    z->zs.avail_in = (uInt)z->job->len;
    if (z->mode == ZS_UNZIP && !z->sniffed && z->job->len > 0) {
      z->sniffed = true;
      z->gzip_seen = z->job->data[0] == ZS_GZIP_ID1;
    }
  }
  if (z->out == NULL) z->out = scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, (double)z->chunk_size));
  uInt avail_before = (uInt)(z->chunk_size - z->out_off);
  z->zs.next_out = (Bytef *)z->out->data + z->out_off;
  z->zs.avail_out = avail_before;
  uInt in_before = z->zs.avail_in;
  int rc = zs_step(z);
  /* Concatenated gzip members: trailing zero bytes are ignored, anything else is the next member. */
  while (rc == Z_STREAM_END && (z->mode == ZS_GUNZIP || (z->mode == ZS_UNZIP && z->gzip_seen)) && z->zs.avail_in > 0 &&
         z->zs.next_in[0] != 0) {
    inflateReset(&z->zs);
    rc = zs_step(z);
  }
  switch (rc) {
  case Z_STREAM_END: break;
  case Z_OK:
  case Z_BUF_ERROR:
    if (z->zs.avail_out != 0 && z->job_flush == Z_FINISH) {
      zs_job_release(z);
      zs_codec_error(s, z, Z_BUF_ERROR, "unexpected end of file");
      return;
    }
    break;
  case Z_NEED_DICT:
    zs_job_release(z);
    zs_codec_error(s, z, rc, z->dict == NULL ? "Missing dictionary" : "Bad dictionary");
    return;
  default:
    zs_job_release(z);
    zs_codec_error(s, z, rc, "Zlib error");
    return;
  }
  z->bytes_written += (double)(in_before - z->zs.avail_in);
  uInt avail_out = z->zs.avail_out;
  size_t have = (size_t)(avail_before - avail_out);
  if (have > 0) {
    ScrBytes *view = scr_bytes_stamp_buffer(scr_bytes_subarray(z->out, (double)z->out_off, (double)(z->out_off + have)));
    z->out_off += have;
    scr_stream_push(s, view);
    scr_bytes_release(view);
    if (scr_exc_pending()) return;
    if (scr_stream_prop(s, "destroyed") != 0 || !z->live) { /* closed by the listener */
      zs_complete(s, z);
      return;
    }
  }
  if (avail_out == 0 || z->out_off >= z->chunk_size) {
    scr_bytes_release(z->out);
    z->out = NULL;
    z->out_off = 0;
  }
  if (avail_out == 0) {
    zs_schedule(s);
    return;
  }
  if (z->zs.avail_in > 0) {
    /* The compressed stream ended with input left over. */
    if (z->reject_garbage) {
      /* Node hands this one to the write (or flush) callback, so the write is over when the stream is destroyed. */
      bool final = z->job_final;
      zs_job_release(z);
      ScrError *e = zs_error("ERR_TRAILING_JUNK_AFTER_STREAM_END", 0, false,
                             "Trailing junk found after the end of the compressed stream");
      if (final) scr_stream_flush_done(s, e, NULL, NULL);
      else scr_stream_transform_done(s, e, NULL, NULL);
      return;
    }
    if (scr_stream_prop(s, "rs:ended") == 0) scr_stream_push_null(s);
    if (scr_exc_pending()) return;
  }
  zs_complete(s, z);
}

/* ── scheduling ───────────────────────────────────────────────────────── */

static void zs_immediate_fn(ScrClosure *c) {
  ScrStream *s = (ScrStream *)scr_box_get_ref(c->caps[0]); /* +1 */
  zs_round(s);
  scr_stream_release(s);
}

static void zs_schedule(ScrStream *s) {
  ScrClosure *c = scr_closure_new((void *)&zs_immediate_fn, 1);
  c->caps[0] = scr_box_new_obj(&scr_stream_retain_v, &scr_stream_release_v, &scr_stream_trace);
  scr_box_set_ref(c->caps[0], scr_stream_retain(s));
  scr_set_immediate(c);
}

/* Node's maxFlush: NO_FLUSH < BLOCK < PARTIAL < SYNC < FULL < FINISH. */
static int zs_rank(int f) { return f == Z_BLOCK ? 1 : f == Z_NO_FLUSH ? 0 : f == Z_FINISH ? 5 : f + 1; }

static void zs_start(ScrStream *s, ScrZlibStream *z, ScrBytes *chunk /*borrowed*/, bool final) {
  int flush = z->flush_default;
  z->has_job_mark = false;
  for (size_t i = 0; i < z->nmarks; i++) {
    if (z->marks[i].chunk != chunk) continue;
    z->job_mark = z->marks[i];
    z->has_job_mark = true;
    flush = z->job_mark.kind;
    memmove(&z->marks[i], &z->marks[i + 1], (z->nmarks - i - 1) * sizeof *z->marks);
    z->nmarks--;
    break;
  }
  if (scr_stream_prop(s, "writableEnded") != 0 && scr_stream_prop(s, "writableLength") == (double)chunk->len &&
      zs_rank(z->finish_flush) > zs_rank(flush)) {
    flush = z->finish_flush;
  }
  z->job = scr_bytes_retain(chunk);
  z->job_flush = flush;
  z->job_final = final;
  z->job_fresh = true;
  zs_schedule(s);
}

/* ── the native option callbacks ──────────────────────────────────────── */

/* Their ScrClosure is a bare marker with no captures: the state hangs off
 * the stream's ext slot, and the engine only reads "a _transform exists"
 * from the callback slot. */
static void scr_zlib_stream_noop_clo(ScrClosure *c) { (void)c; }

static ScrClosure *scr_zlib_stream_marker(void) {
  return scr_closure_new((void *)&scr_zlib_stream_noop_clo, 0);
}

static void scr_zlib_stream_transform_inv(ScrClosure *cb, ScrStream *s, ScrBytes *chunk) {
  (void)cb;
  ScrZlibStream *z = (ScrZlibStream *)scr_stream_ext(s);
  if (z == NULL || !z->live) {
    scr_stream_transform_done(s, NULL, NULL, NULL);
    return;
  }
  zs_start(s, z, chunk, false);
}

static void scr_zlib_stream_flush_inv(ScrClosure *cb, ScrStream *s) {
  (void)cb;
  ScrZlibStream *z = (ScrZlibStream *)scr_stream_ext(s);
  if (z == NULL || !z->live) {
    scr_stream_flush_done(s, NULL, NULL, NULL);
    return;
  }
  ScrBytes *empty = scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, 0));
  zs_start(s, z, empty, true);
  scr_bytes_release(empty);
}

static void scr_zlib_stream_destroy_inv(ScrClosure *cb, ScrStream *s, ScrError *err /*borrowed*/) {
  (void)cb;
  ScrZlibStream *z = (ScrZlibStream *)scr_stream_ext(s);
  /* The inv receives `err` BORROWED while scr_stream_destroy_done MOVES it. */
  ScrError *out = err != NULL ? scr_error_retain(err) : NULL;
  /* A destroy mid-member must not leave the window allocated until the
   * collector runs: that is the memory this surface exists to bound. */
  if (z != NULL) zs_end(z);
  scr_stream_destroy_done(s, out); /* moves */
}

/* ── options ──────────────────────────────────────────────────────────── */

static const ScrDyn *zs_opt(const ScrDyn *opts, const char *key) {
  if (opts == NULL || opts->kind != SCR_DYN_OBJ) return NULL;
  ScrDyn *v = scr_dyn_obj_get((ScrDyn *)opts, key, strlen(key));
  return v == NULL || v->kind == SCR_DYN_UNDEF ? NULL : v;
}

static void zs_out_of_range(const char *name, const char *range, double got) {
  char num[48];
  size_t n = scr_f64_to_str(got, num);
  num[n] = '\0';
  char msg[220];
  int len = snprintf(msg, sizeof msg, "The value of \"options.%s\" is out of range. It must be %s. Received %s", name, range, num);
  scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
}

/* Node's checkRangesOrGetDefault over checkFiniteNumber: absent and NaN take the default, a non-number is a TypeError, an
 * infinity or a value outside [lo, hi] a RangeError. false with the throw pending. */
static bool zs_num(const ScrDyn *opts, const char *key, double lo, double hi, double dflt, double *out) {
  *out = dflt;
  const ScrDyn *v = zs_opt(opts, key);
  if (v == NULL) return true;
  if (v->kind != SCR_DYN_NUM) {
    char name[48];
    snprintf(name, sizeof name, "options.%s", key);
    scr_dyn_prop_type_fail(name, "of type number", v);
    return false;
  }
  double n = v->v.num;
  if (isnan(n)) return true;
  if (!isfinite(n)) {
    zs_out_of_range(key, "a finite number", n);
    return false;
  }
  if (n < lo || n > hi) {
    char range[96];
    if (isinf(hi)) snprintf(range, sizeof range, ">= %.0f", lo);
    else snprintf(range, sizeof range, ">= %.0f and <= %.0f", lo, hi);
    zs_out_of_range(key, range, n);
    return false;
  }
  *out = n;
  return true;
}

/* Stream (not zlib) options: highWaterMark and its sided spellings, autoDestroy, emitClose. */
static double zs_hwm_opt(const ScrDyn *opts, const char *sided) {
  const ScrDyn *v = zs_opt(opts, "highWaterMark");
  if (v == NULL) v = zs_opt(opts, sided);
  return v != NULL && v->kind == SCR_DYN_NUM && v->v.num >= 0 ? v->v.num : -1;
}

static bool zs_flag_opt(const ScrDyn *opts, const char *key) {
  const ScrDyn *v = zs_opt(opts, key);
  return v == NULL || !(v->kind == SCR_DYN_BOOL && !v->v.b);
}

static const ScrStreamNativeOps zs_native_ops;

/* ── the constructor ──────────────────────────────────────────────────── */

ScrStream *scr_zlib_create_stream(double mode, const ScrDyn *opts) {
  int m = (int)mode;
  ScrZlibStream *z = calloc(1, sizeof *z);
  if (z == NULL) scr_trap("scriptc: out of memory\n");
  z->mode = m;
  z->window_bits = 15;
  z->level = Z_DEFAULT_COMPRESSION;
  z->mem_level = 8;
  z->strategy = Z_DEFAULT_STRATEGY;
  z->flush_default = Z_NO_FLUSH;
  z->finish_flush = Z_FINISH;
  z->chunk_size = ZS_DEFAULT_CHUNK;
  if (opts != NULL && opts->kind == SCR_DYN_OBJ) {
    double v;
    const ScrDyn *wb = zs_opt(opts, "windowBits");
    /* Node rewrites { windowBits: 8 } to 9 on the caller's object for deflateRaw. */
    if (m == ZS_DEFLATE_RAW && wb != NULL && wb->kind == SCR_DYN_NUM && wb->v.num == 8) {
      scr_dyn_obj_set((ScrDyn *)opts, "windowBits", 10, scr_dyn_new_num(9)); /* takes the number */
    }
    bool inflate_mode = m == ZS_INFLATE || m == ZS_GUNZIP || m == ZS_UNZIP;
    ScrDyn *raw_wb = scr_dyn_obj_get((ScrDyn *)opts, "windowBits", 10);
    if (inflate_mode && (raw_wb == NULL || raw_wb->kind == SCR_DYN_UNDEF || raw_wb->kind == SCR_DYN_NULL ||
                         (raw_wb->kind == SCR_DYN_NUM && raw_wb->v.num == 0))) {
      z->window_bits = 0;
    } else {
      if (!zs_num(opts, "windowBits", m == ZS_GZIP ? 9 : 8, 15, 15, &v)) goto fail;
      z->window_bits = (int)v;
    }
    if (!zs_num(opts, "level", -1, 9, -1, &v)) goto fail;
    z->level = (int)v;
    if (!zs_num(opts, "memLevel", 1, 9, 8, &v)) goto fail;
    z->mem_level = (int)v;
    if (!zs_num(opts, "strategy", 0, 4, 0, &v)) goto fail;
    z->strategy = (int)v;
    const ScrDyn *d = zs_opt(opts, "dictionary");
    if (d != NULL) {
      if (d->kind != SCR_DYN_BYTES && d->kind != SCR_DYN_ARRBUF) {
        scr_dyn_prop_type_fail("options.dictionary", "an instance of Buffer, TypedArray, DataView, or ArrayBuffer", d);
        goto fail;
      }
      size_t n = d->v.bytes->len * scr_bytes_elem_size(d->v.bytes->elem);
      z->dict = scr_bytes_new(SCR_BYTES_U8, (double)n);
      if (n > 0) memcpy(z->dict->data, d->v.bytes->data, n);
    }
    if (!zs_num(opts, "chunkSize", 64, INFINITY, ZS_DEFAULT_CHUNK, &v)) goto fail;
    z->chunk_size = v > 0x7fffffff ? 0x7fffffffu : (uInt)v;
    if (!zs_num(opts, "flush", 0, 5, Z_NO_FLUSH, &v)) goto fail;
    z->flush_default = (int)v;
    if (!zs_num(opts, "finishFlush", 0, 5, Z_FINISH, &v)) goto fail;
    z->finish_flush = (int)v;
    if (!zs_num(opts, "maxOutputLength", 1, 9007199254740991.0, 1, &v)) goto fail;
    const ScrDyn *g = zs_opt(opts, "rejectGarbageAfterEnd");
    z->reject_garbage = g != NULL && g->kind == SCR_DYN_BOOL && g->v.b;
  }
  int rc;
  if (zs_is_deflate(z)) {
    rc = deflateInit2(&z->zs, z->level, Z_DEFLATED, zs_wbits(z), z->mem_level, z->strategy);
  } else {
    rc = inflateInit2(&z->zs, zs_wbits(z));
  }
  if (rc != Z_OK) {
    scr_zlib_stream_drop(z);
    if (rc == Z_MEM_ERROR) scr_trap("scriptc: out of memory\n");
    scr_throw_error_msg_code(SCR_ERR_ERROR, "Init error", 10, "ERR_ZLIB_INITIALIZATION_FAILED");
    return NULL;
  }
  z->live = true;
  if (zs_set_dictionary(z) != Z_OK) {
    scr_zlib_stream_drop(z);
    scr_throw_error_msg_code(SCR_ERR_ERROR, "Failed to set dictionary", 24, "ERR_ZLIB_INITIALIZATION_FAILED");
    return NULL;
  }
  /* Node's zlib streams take the platform's default highWaterMark on both halves. */
  ScrStream *s = scr_stream_new_transform(
      zs_hwm_opt(opts, "readableHighWaterMark"), zs_hwm_opt(opts, "writableHighWaterMark"),
      /*auto_destroy*/ zs_flag_opt(opts, "autoDestroy"), /*emit_close*/ zs_flag_opt(opts, "emitClose"),
      /*allow_half_open*/ true, /*readable_side*/ true, /*writable_side*/ true,
      scr_zlib_stream_marker(), &scr_zlib_stream_transform_inv,
      scr_zlib_stream_marker(), &scr_zlib_stream_flush_inv,
      scr_zlib_stream_marker(), &scr_zlib_stream_destroy_inv);
  static const char *const names[] = {"Inflate", "InflateRaw", "Gunzip", "Unzip", "Deflate", "DeflateRaw", "Gzip"};
  scr_stream_set_ext(s, z, &scr_zlib_stream_drop);
  scr_stream_set_cls(s, names[m]);
  scr_stream_set_native(s, &zs_native_ops);
  return s;
fail:
  scr_zlib_stream_drop(z);
  return NULL;
}

/* The four zero-argument decompressor entry points. */
ScrStream *scr_zlib_create_inflate(void) { return scr_zlib_create_stream(ZS_INFLATE, NULL); }
ScrStream *scr_zlib_create_inflate_raw(void) { return scr_zlib_create_stream(ZS_INFLATE_RAW, NULL); }
ScrStream *scr_zlib_create_gunzip(void) { return scr_zlib_create_stream(ZS_GUNZIP, NULL); }
ScrStream *scr_zlib_create_unzip(void) { return scr_zlib_create_stream(ZS_UNZIP, NULL); }

/* ── flush / params / reset / close / bytesWritten ────────────────────── */

/* The zlib state behind a stream, or NULL (with Node's TypeError pending) when the stream is not a zlib one: a JavaScript
 * receiver typed as a plain stream reaches here. */
static const ScrStreamNativeOps zs_native_ops;
static ScrZlibStream *zs_of(ScrStream *s, const char *member) {
  if (scr_stream_native(s) == &zs_native_ops) return (ScrZlibStream *)scr_stream_ext(s);
  char msg[96];
  int n = snprintf(msg, sizeof msg, "stream.%s is not a function", member);
  scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
  return NULL;
}

static void zs_next_tick_or_drop(ScrClosure *cb) {
  if (cb != NULL) scr_next_tick(cb);
}

static void zs_write_mark(ScrStream *s, ScrZlibStream *z, ScrZlibMark mark, ScrClosure *cb /*moves*/) {
  if (z->nmarks == z->cap_marks) {
    z->cap_marks = z->cap_marks ? z->cap_marks * 2 : 2;
    z->marks = realloc(z->marks, z->cap_marks * sizeof *z->marks);
    if (z->marks == NULL) scr_trap("scriptc: out of memory\n");
  }
  mark.chunk = scr_bytes_stamp_buffer(scr_bytes_new(SCR_BYTES_U8, 0));
  z->marks[z->nmarks++] = mark;
  scr_stream_write(s, mark.chunk, cb);
}

/* flush([kind], [callback]): kind < 0 = Node's default full flush. cb moves. */
void scr_zlib_flush(ScrStream *s, double kind, ScrClosure *cb) {
  ScrZlibStream *z = zs_of(s, "flush");
  if (z == NULL) {
    if (cb) scr_closure_release(cb);
    return;
  }
  if (scr_stream_prop(s, "writableFinished") != 0) {
    zs_next_tick_or_drop(cb);
    return;
  }
  if (scr_stream_prop(s, "writableEnded") != 0) {
    if (cb) {
      ScrStr *end = scr_str_new("end", 3);
      scr_emitter_release(scr_emitter_on((ScrEmitter *)s, end, cb, scr_ee_inv_fixed0, true, false));
      scr_str_release(end);
    }
    return;
  }
  ScrZlibMark mark = {NULL, kind < 0 ? Z_FULL_FLUSH : (int)kind, false, 0, 0};
  if (kind >= 0 && (kind > Z_BLOCK || kind != (double)(int)kind)) {
    static const char msg[] = "The \"chunk\" argument must be of type string or an instance of Buffer, TypedArray, or DataView. "
                              "Received undefined";
    if (cb) scr_closure_release(cb);
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_ARG_TYPE");
    return;
  }
  zs_write_mark(s, z, mark, cb);
}

static bool zs_range_check(const char *name, double v, double lo, double hi) {
  if (isfinite(v) && v >= lo && v <= hi) return true;
  char num[48];
  size_t n = scr_f64_to_str(v, num);
  num[n] = '\0';
  char range[64];
  if (!isfinite(v)) snprintf(range, sizeof range, "a finite number");
  else snprintf(range, sizeof range, ">= %.0f and <= %.0f", lo, hi);
  char msg[200];
  int len = snprintf(msg, sizeof msg, "The value of \"%s\" is out of range. It must be %s. Received %s", name, range, num);
  scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
  return false;
}

/* params(level, strategy, callback): a sync flush, then the new settings. cb moves. */
void scr_zlib_params(ScrStream *s, double level, double strategy, ScrClosure *cb) {
  ScrZlibStream *z = zs_of(s, "params");
  if (z == NULL || !zs_range_check("level", level, -1, 9) || !zs_range_check("strategy", strategy, 0, 4)) {
    if (cb) scr_closure_release(cb);
    return;
  }
  if (z->level == (int)level && z->strategy == (int)strategy) {
    zs_next_tick_or_drop(cb);
    return;
  }
  if (scr_stream_prop(s, "writableEnded") != 0) {
    scr_zlib_flush(s, Z_SYNC_FLUSH, cb);
    return;
  }
  ScrZlibMark mark = {NULL, Z_SYNC_FLUSH, true, (int)level, (int)strategy};
  zs_write_mark(s, z, mark, cb);
}

void scr_zlib_reset(ScrStream *s) {
  ScrZlibStream *z = zs_of(s, "reset");
  if (z == NULL) return;
  if (!z->live) {
    static const char msg[] =
        "zlib binding closed\nThis is caused by either a bug in Node.js or incorrect usage of Node.js internals.\n"
        "Please open an issue with this stack trace at https://github.com/nodejs/node/issues\n";
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, sizeof msg - 1, "ERR_INTERNAL_ASSERTION");
    return;
  }
  if (zs_is_deflate(z)) deflateReset(&z->zs);
  else inflateReset(&z->zs);
  zs_set_dictionary(z);
  z->gzip_seen = false;
  z->sniffed = false;
}

/* close([callback]): finished(this, callback), then destroy(). cb borrowed (NULL or a function value). */
void scr_zlib_close(ScrStream *s, const ScrDyn *cb) {
  if (zs_of(s, "close") == NULL) return;
  if (cb != NULL && cb->kind == SCR_DYN_FUNC) {
    scr_closure_release(scr_stream_finished_dyn(s, (ScrDyn *)cb));
  }
  scr_stream_release(scr_stream_destroy(s, NULL));
}

double scr_zlib_bytes_written(ScrStream *s) {
  /* Not a zlib stream: Node reads the absent property as undefined; the static type is number, so this is NaN. */
  return scr_stream_native(s) == &zs_native_ops ? ((ScrZlibStream *)scr_stream_ext(s))->bytes_written : NAN;
}

/* ── the same members on a BOXED stream (`this.reset()` inside a listener) ── */

static void zs_dyn_cb_fn(ScrClosure *c) {
  ScrDyn *fn = (ScrDyn *)scr_box_get_ref(c->caps[0]); /* +1 */
  ScrDyn *r = scr_dyn_call(fn, NULL, 0, "callback");
  if (r != NULL) scr_dyn_release(r);
  scr_dyn_release(fn);
}

static ScrClosure *zs_dyn_cb(const ScrDyn *fn) {
  if (fn == NULL || fn->kind != SCR_DYN_FUNC) return NULL;
  ScrClosure *c = scr_closure_new((void *)&zs_dyn_cb_fn, 1);
  c->caps[0] = scr_box_new_obj(&scr_dyn_retain_v, &scr_dyn_release_v, &scr_dyn_trace_v);
  scr_box_set_ref(c->caps[0], scr_dyn_retain((ScrDyn *)fn));
  return c;
}

static double zs_dyn_num(const ScrDyn *v, double dflt) { return v != NULL && v->kind == SCR_DYN_NUM ? v->v.num : dflt; }

static ScrDyn *zs_dyn_invoke(ScrStream *s, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc,
                             bool *handled) {
  *handled = true;
  if (strcmp(method, "reset") == 0) {
    scr_zlib_reset(s);
  } else if (strcmp(method, "close") == 0) {
    scr_zlib_close(s, argc > 0 ? args[0] : NULL);
  } else if (strcmp(method, "flush") == 0) {
    bool kind_first = argc > 0 && args[0]->kind != SCR_DYN_FUNC && args[0]->kind != SCR_DYN_UNDEF;
    double kind = kind_first ? zs_dyn_num(args[0], 99) : -1;
    const ScrDyn *cb = kind_first ? (argc > 1 ? args[1] : NULL) : (argc > 0 && args[0]->kind == SCR_DYN_FUNC ? args[0] : argc > 1 ? args[1] : NULL);
    scr_zlib_flush(s, kind, zs_dyn_cb(cb));
  } else if (strcmp(method, "params") == 0) {
    scr_zlib_params(s, zs_dyn_num(argc > 0 ? args[0] : NULL, NAN), zs_dyn_num(argc > 1 ? args[1] : NULL, NAN),
                    zs_dyn_cb(argc > 2 ? args[2] : NULL));
  } else {
    *handled = false;
    return NULL;
  }
  (void)self;
  return scr_exc_pending() ? NULL : scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *zs_dyn_get(ScrStream *s, const char *key, size_t len) {
  if (len == 12 && memcmp(key, "bytesWritten", 12) == 0) return scr_dyn_new_num(scr_zlib_bytes_written(s));
  return NULL;
}

static const ScrStreamNativeOps zs_native_ops = {&zs_dyn_invoke, &zs_dyn_get, true};
