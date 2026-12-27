/* Regular expressions (see scr_runtime.h for the API contract).
 *
 * The engine is quickjs-ng's libregexp — the exact ECMAScript regex
 * implementation the dynamic island uses — compiled standalone (libregexp.c
 * + libunicode.c; cutils is header-only) and linked ONLY into programs that
 * contain a regex literal. This file is likewise regex-only: it is NOT in
 * the always-compiled runtime source list (see cc.ts), so regex-free
 * programs keep a byte-identical link line.
 *
 * - Every ScrRegex today is an immortal interned literal (the compiler
 *   emits one static per distinct (pattern, flags) pair, like string
 *   literals). The pattern is compiled to bytecode LAZILY on first use and
 *   cached on the struct; a pattern lre_compile rejects aborts with a clear
 *   message (Node throws SyntaxError at parse time — documented divergence;
 *   rare, since tsc's parser has already syntax-checked the literal).
 * - Subjects are matched as UTF-16: lre_exec runs over a per-call
 *   conversion of the UTF-8 subject (cbuf_type 1), so every index libregexp
 *   reports is a UTF-16 code-unit index — .length/slice/charCodeAt exact,
 *   like Node. Correctness-first: the conversion is O(n) per call.
 * - Match loops mirror quickjs.c's own (JS_RegExpDelete /
 *   js_regexp_Symbol_replace): capture buffers are sized by
 *   lre_get_alloc_count (NOT capture_count*2 — the executor writes
 *   temporary registers past the capture slots), unmatched groups leave
 *   NULL pointers, and zero-length matches advance by one code unit — or by
 *   a whole surrogate pair under /u (AdvanceStringIndex).
 * - Statefulness: lastIndex lives on the ScrRegex. exec/test on a /g or /y
 *   regex read and write it (scr_regex_run); a /g or /y LITERAL is cloned per
 *   evaluation so two evaluations never share one. match() on a /g regex
 *   answers every match's text and leaves lastIndex 0; replace/replaceAll
 *   follow Symbol.replace (g: reset to 0 and leave 0; sticky non-g: one
 *   exec from lastIndex); matchAll starts at the receiver's lastIndex and
 *   never writes it; split never touches it.
 */
#include "scr_runtime.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static const char *scr_v8_regex_error(const char *lre, const char *pat, size_t patlen);

#include "libregexp.h"

static void scr_regex_oom(void) {
  scr_trap("scriptc: out of memory\n");
}

/* ── libregexp host hooks ─────────────────────────────────────────────
 * Static builds provide the minimal hooks (malloc-backed, no interrupt,
 * no stack guard — patterns come from source literals and the executor's
 * backtrack stack is heap-allocated). */
/* Every regex call passes NO context, in every build: a regex never boots the engine. The static build supplies the
 * three hooks below. The engine builds (SCR_DYNAMIC, SCR_ENGINE) link the archive, whose quickjs.c already defines them
 * (defining them here would be a duplicate symbol), and the vendored definitions answer a NULL opaque exactly as the
 * ones below do (no stack guard, no interrupt, plain libc allocation; see vendor/README.md). The island's own RegExp
 * keeps passing its JSContext through the same hooks. */
static void *lre_opaque(void) { return NULL; }
#if !defined(SCR_DYNAMIC) && !defined(SCR_ENGINE)
bool lre_check_stack_overflow(void *opaque, size_t alloca_size) {
  (void)opaque;
  (void)alloca_size;
  return false;
}

int lre_check_timeout(void *opaque) {
  (void)opaque;
  return 0;
}

void *lre_realloc(void *opaque, void *ptr, size_t size) {
  (void)opaque;
  if (size == 0) {
    free(ptr);
    return NULL;
  }
  return realloc(ptr, size);
}
#endif /* !SCR_DYNAMIC && !SCR_ENGINE */

/* ── lazy compilation ─────────────────────────────────────────────────
 * Compiled bytecodes are cached on the immortal ScrRegex statics and freed
 * at exit through lre_realloc (registered AFTER the first compile, so under
 * --dynamic it runs before the LIFO-later island teardown and the island's
 * allocation audit sees the bytecode gone).
 */

static ScrRegex **scr_compiled = NULL;
static size_t scr_compiled_len = 0, scr_compiled_cap = 0;

static void scr_regex_free_bytecodes(void) {
  for (size_t i = 0; i < scr_compiled_len; i++) {
    lre_realloc(lre_opaque(), scr_compiled[i]->bc, 0);
    scr_compiled[i]->bc = NULL;
  }
  free(scr_compiled);
  scr_compiled = NULL;
  scr_compiled_len = scr_compiled_cap = 0;
}

static void scr_note_compiled(ScrRegex *re) {
  if (scr_compiled_len == scr_compiled_cap) {
    scr_compiled_cap = scr_compiled_cap ? scr_compiled_cap * 2 : 8;
    scr_compiled = realloc(scr_compiled, scr_compiled_cap * sizeof *scr_compiled);
    if (!scr_compiled) scr_regex_oom();
  }
  if (scr_compiled_len == 0) scr_atexit(scr_regex_free_bytecodes);
  scr_compiled[scr_compiled_len++] = re;
}

/* Flags string → LRE_FLAG_* mask. The frontend fences the LITERAL flag
 * alphabet to g/i/m/s/u/v/y and scr_regex_new validates the RUNTIME string
 * against the same alphabet, so the two agree and 'v' arrives here from
 * either. ('d' reaches neither: lowerRegexLiteral refuses the literal and
 * scr_regex_new refuses the string.) Anything else here is a compiler
 * bug. */
static int scr_lre_flags(const ScrStr *flags) {
  int mask = 0;
  for (size_t i = 0; i < flags->len; i++) {
    switch (flags->data[i]) {
      case 'g': mask |= LRE_FLAG_GLOBAL; break;
      case 'i': mask |= LRE_FLAG_IGNORECASE; break;
      case 'm': mask |= LRE_FLAG_MULTILINE; break;
      case 's': mask |= LRE_FLAG_DOTALL; break;
      case 'u': mask |= LRE_FLAG_UNICODE; break;
      case 'v': mask |= LRE_FLAG_UNICODE_SETS; break;
      case 'y': mask |= LRE_FLAG_STICKY; break;
      case 'd': mask |= LRE_FLAG_INDICES; break; /* recorded only: exec builds `indices` itself */
      default:
        scr_trap_fmt("scriptc: internal error: unexpected regex flag '%c'\n",
                     flags->data[i]);
    }
  }
  return mask;
}

/* Without /u OR /v, JS treats the pattern itself as UTF-16 code units: an
 * astral character in the pattern SOURCE is two separate surrogate units.
 * /v is a unicode-mode grammar exactly as /u is, so BOTH callers gate this
 * re-encoding on the pair — running it under /v would corrupt an astral
 * pattern into two lone surrogates.
 * libregexp expects that spelled as CESU-8 (quickjs feeds it
 * JS_ToCStringLen2(cesu8=true) for non-unicode patterns), so a non-/u
 * pattern containing a 4-byte UTF-8 sequence is re-encoded: each astral
 * code point becomes two 3-byte surrogate encodings. Returns NULL when the
 * pattern needs no re-encoding (the common case — no copy). */
static char *scr_pattern_cesu8(const ScrStr *src, size_t *plen) {
  bool has_astral = false;
  for (size_t i = 0; i < src->len; i++) {
    if ((unsigned char)src->data[i] >= 0xF0) {
      has_astral = true;
      break;
    }
  }
  if (!has_astral) return NULL;
  char *out = malloc(src->len / 2 * 3 + src->len + 1); /* 4 bytes → 6 worst case */
  if (!out) scr_regex_oom();
  size_t o = 0;
  for (size_t i = 0; i < src->len;) {
    unsigned char c = (unsigned char)src->data[i];
    if (c < 0xF0) {
      out[o++] = src->data[i++];
      continue;
    }
    uint32_t cp = ((uint32_t)(c & 0x07) << 18) |
                  ((uint32_t)((unsigned char)src->data[i + 1] & 0x3F) << 12) |
                  ((uint32_t)((unsigned char)src->data[i + 2] & 0x3F) << 6) |
                  ((unsigned char)src->data[i + 3] & 0x3F);
    i += 4;
    uint32_t hi = 0xD800 + ((cp - 0x10000) >> 10);
    uint32_t lo = 0xDC00 + ((cp - 0x10000) & 0x3FF);
    out[o++] = (char)(0xE0 | (hi >> 12));
    out[o++] = (char)(0x80 | ((hi >> 6) & 0x3F));
    out[o++] = (char)(0x80 | (hi & 0x3F));
    out[o++] = (char)(0xE0 | (lo >> 12));
    out[o++] = (char)(0x80 | ((lo >> 6) & 0x3F));
    out[o++] = (char)(0x80 | (lo & 0x3F));
  }
  /* lre_compile needs the NUL sentinel in ADDITION to buf_len: quickjs
   * always hands it NUL-terminated C strings, and the parser reads *p
   * against '\0' at end-of-pattern (found the hard way — an unterminated
   * buffer reports "extraneous characters at the end"). */
  out[o] = '\0';
  *plen = o;
  return out;
}

/* The compiled bytecode, compiling (and caching) on first use. */
static uint8_t *scr_regex_bc(ScrRegex *re) {
  if (re->proto) return scr_regex_bc(re->proto); /* a clone borrows its literal's */
  if (re->bc) return re->bc;
  int flags = scr_lre_flags(re->flags);
  const char *pat = re->source->data;
  size_t pat_len = re->source->len;
  char *cesu = NULL;
  if (!(flags & (LRE_FLAG_UNICODE | LRE_FLAG_UNICODE_SETS))) {
    cesu = scr_pattern_cesu8(re->source, &pat_len);
    if (cesu) pat = cesu;
  }
  char error_msg[64];
  int bc_len;
  uint8_t *bc = lre_compile(&bc_len, error_msg, sizeof error_msg, pat, pat_len,
                            flags, lre_opaque());
  free(cesu);
  if (!bc) {
    /* Node rejects the pattern with a SyntaxError at PARSE time; scriptc
     * compiles lazily, so the failure lands here (documented divergence —
     * tsc's parser has already caught plain syntax errors, so this is
     * rare). */
    fflush(stdout);
    scr_trap_fmt("scriptc: SyntaxError: Invalid regular expression: /%s/%s: %s\n",
                 re->source->data, re->flags->data, error_msg);
  }
  re->bc = bc;
  scr_note_compiled(re);
  return bc;
}

/* ── RC entry points ──────────────────────────────────────────────────
 * Dead paths today (every regex value is an immortal interned literal);
 * correct anyway so dynamic construction can arrive without surprises. */

void scr_regex_release(ScrRegex *re) {
  if (!re || re->rc == SIZE_MAX) return;
  if (--re->rc == 0) {
    scr_str_release(re->source);
    scr_str_release(re->flags);
    if (re->proto) scr_regex_release(re->proto);
    else if (re->bc) lre_realloc(lre_opaque(), re->bc, 0);
    free(re);
  }
}

ScrRegex *scr_regex_clone(ScrRegex *proto) {
  ScrRegex *re = calloc(1, sizeof *re);
  if (!re) scr_regex_oom();
  re->rc = 1;
  re->source = scr_str_retain(proto->source);
  re->flags = scr_str_retain(proto->flags);
  re->proto = proto->proto ? proto->proto : proto;
  if (re->proto->rc != SIZE_MAX) re->proto->rc++;
  return re;
}

double scr_regex_get_last_index(ScrRegex *re) { return re->last_index; }
void scr_regex_set_last_index(ScrRegex *re, double v) { re->last_index = v; }

void *scr_regex_retain_v(void *re) { return scr_regex_retain(re); }
void scr_regex_release_v(void *re) { scr_regex_release(re); }

ScrStr *scr_regex_source(ScrRegex *re) { return scr_str_retain(re->source); }
ScrStr *scr_regex_flags(ScrRegex *re) { return scr_str_retain(re->flags); }

/* ── UTF-8 ⇄ UTF-16 (the exec buffer strategy) ──────────────────────── */

/* Subject as freshly-malloc'd UTF-16 code units (strings are well-formed
 * UTF-8, so no validation). Unit count ≤ byte count. */
static uint16_t *scr_to_utf16(const ScrStr *s, int *plen) {
  uint16_t *u = malloc((s->len ? s->len : 1) * sizeof(uint16_t));
  if (!u) scr_regex_oom();
  int n = 0;
  for (size_t i = 0; i < s->len;) {
    unsigned char c = (unsigned char)s->data[i];
    uint32_t cp;
    if (c < 0x80) {
      cp = c;
      i += 1;
    } else if (c < 0xE0) {
      cp = ((uint32_t)(c & 0x1F) << 6) | ((unsigned char)s->data[i + 1] & 0x3F);
      i += 2;
    } else if (c < 0xF0) {
      cp = ((uint32_t)(c & 0x0F) << 12) |
           ((uint32_t)((unsigned char)s->data[i + 1] & 0x3F) << 6) |
           ((unsigned char)s->data[i + 2] & 0x3F);
      i += 3;
    } else {
      cp = ((uint32_t)(c & 0x07) << 18) |
           ((uint32_t)((unsigned char)s->data[i + 1] & 0x3F) << 12) |
           ((uint32_t)((unsigned char)s->data[i + 2] & 0x3F) << 6) |
           ((unsigned char)s->data[i + 3] & 0x3F);
      i += 4;
    }
    if (cp >= 0x10000) {
      u[n++] = (uint16_t)(0xD800 + ((cp - 0x10000) >> 10));
      u[n++] = (uint16_t)(0xDC00 + ((cp - 0x10000) & 0x3FF));
    } else {
      u[n++] = (uint16_t)cp;
    }
  }
  if (__builtin_expect(scr_str_halved(s), 0) && n > 0) { /* the lone halves the string remembers at its edges */
    if (scr_str_head_half(s) >= 0) u[0] = (uint16_t)scr_str_head_half(s);
    if (scr_str_tail_half(s) >= 0) u[n - 1] = (uint16_t)scr_str_tail_half(s);
  }
  *plen = n;
  return u;
}

/* Append u[start..end) as UTF-8. A lone surrogate (a non-/u match boundary split an astral pair) is written in its 3-byte
 * form, which lives only inside the builder: scr_jb_finish_halves joins it with its partner or turns it into the string's
 * own form (U+FFFD plus the mark). */
static void scr_jb_put_utf16(ScrJsonBuf *b, const uint16_t *u, int start, int end) {
  for (int i = start; i < end; i++) {
    uint32_t cp = u[i];
    if (cp >= 0xD800 && cp < 0xDC00 && i + 1 < end && u[i + 1] >= 0xDC00 &&
        u[i + 1] < 0xE000) {
      cp = 0x10000 + ((cp - 0xD800) << 10) + (u[i + 1] - 0xDC00);
      i++;
    }
    if (cp < 0x80) {
      scr_jb_putc(b, (char)cp);
    } else if (cp < 0x800) {
      scr_jb_putc(b, (char)(0xC0 | (cp >> 6)));
      scr_jb_putc(b, (char)(0x80 | (cp & 0x3F)));
    } else if (cp < 0x10000) {
      scr_jb_putc(b, (char)(0xE0 | (cp >> 12)));
      scr_jb_putc(b, (char)(0x80 | ((cp >> 6) & 0x3F)));
      scr_jb_putc(b, (char)(0x80 | (cp & 0x3F)));
    } else {
      scr_jb_putc(b, (char)(0xF0 | (cp >> 18)));
      scr_jb_putc(b, (char)(0x80 | ((cp >> 12) & 0x3F)));
      scr_jb_putc(b, (char)(0x80 | ((cp >> 6) & 0x3F)));
      scr_jb_putc(b, (char)(0x80 | (cp & 0x3F)));
    }
  }
}

/* The builder's text as a string: its raw halves paired where a high one meets a low one, else U+FFFD, remembered at an edge. */
static ScrStr *scr_jb_finish_halves(ScrJsonBuf *b) {
  ScrStr *raw = scr_jb_finish(b);
  const unsigned char *p = (const unsigned char *)raw->data;
  const size_t n = raw->len;
  const unsigned char *hit = memchr(p, 0xED, n);
  while (hit != NULL && !((size_t)(hit - p) + 1 < n && hit[1] >= 0xA0)) hit = memchr(hit + 1, 0xED, n - (size_t)(hit + 1 - p));
  if (hit == NULL) return raw; /* no half: the normal case */
  char *out = malloc(n + 1);
  if (!out) scr_regex_oom();
  size_t o = 0;
  int32_t head = -1, tail = -1;
  for (size_t i = 0; i < n;) {
    if (i + 2 < n && p[i] == 0xED && p[i + 1] >= 0xA0) {
      const uint32_t unit = 0xD000u | ((uint32_t)(p[i + 1] & 0x3F) << 6) | (p[i + 2] & 0x3F);
      if (unit < 0xDC00 && i + 5 < n && p[i + 3] == 0xED && p[i + 4] >= 0xB0) {
        const uint32_t low = 0xD000u | ((uint32_t)(p[i + 4] & 0x3F) << 6) | (p[i + 5] & 0x3F);
        const uint32_t cp = 0x10000u + ((unit - 0xD800u) << 10) + (low - 0xDC00u);
        out[o++] = (char)(0xF0 | (cp >> 18));
        out[o++] = (char)(0x80 | ((cp >> 12) & 0x3F));
        out[o++] = (char)(0x80 | ((cp >> 6) & 0x3F));
        out[o++] = (char)(0x80 | (cp & 0x3F));
        i += 6;
        continue;
      }
      if (i == 0 && unit >= 0xDC00) head = (int32_t)unit;
      if (i + 3 == n && unit < 0xDC00) tail = (int32_t)unit;
      memcpy(out + o, "\xEF\xBF\xBD", 3);
      o += 3;
      i += 3;
      continue;
    }
    out[o++] = (char)p[i++];
  }
  scr_str_release(raw);
  ScrStr *r = head < 0 && tail < 0 ? scr_str_new(out, o) : scr_str_new_halved(out, o, head, tail);
  free(out);
  return r;
}

/* The bytes [from, to) of `s` into the builder, the halves it remembers in their raw form. */
static void scr_jb_put_part(ScrJsonBuf *b, const ScrStr *s, size_t from, size_t to) {
  if (__builtin_expect(scr_str_halved(s), 0) && from < to) {
    const int32_t head = from == 0 ? scr_str_head_half(s) : -1, tail = to == s->len ? scr_str_tail_half(s) : -1;
    const uint16_t units[2] = { (uint16_t)head, (uint16_t)tail };
    if (head >= 0) { scr_jb_put_utf16(b, units, 0, 1); from += 3; }
    if (tail >= 0 && to >= from + 3) {
      scr_jb_write(b, s->data + from, to - 3 - from);
      scr_jb_put_utf16(b, units, 1, 2);
      return;
    }
  }
  scr_jb_write(b, s->data + from, to - from);
}

static ScrStr *scr_str_from_utf16(const uint16_t *u, int start, int end) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_put_utf16(&b, u, start, end);
  return scr_jb_finish_halves(&b);
}

/* ── exec plumbing ────────────────────────────────────────────────────── */

/* One lre_exec over the UTF-16 subject. Returns 1 (match), 0 (no match);
 * engine-level failures (OOM, corrupt bytecode — no timeout handler is
 * installed) abort like every runtime OOM. */
static int scr_exec(uint8_t **capture, const uint8_t *bc, const uint16_t *u,
                     int index, int len) {
  int rc = lre_exec(capture, bc, (const uint8_t *)u, index, len, 1, lre_opaque());
  if (rc < 0) {
    fflush(stdout);
    scr_trap("scriptc: regular expression execution failed\n");
  }
  return rc;
}

/* Capture buffer sized by lre_get_alloc_count: the register-based executor
 * writes temporary registers past the capture pairs (quickjs.c documents
 * sizing by capture_count*2 as a silent heap overflow). */
static uint8_t **scr_capture_alloc(const uint8_t *bc) {
  int n = lre_get_alloc_count(bc);
  uint8_t **cap = malloc((n > 0 ? (size_t)n : 1) * sizeof *cap);
  if (!cap) scr_regex_oom();
  return cap;
}

/* ECMA-262 AdvanceStringIndex: past a whole surrogate pair under /u, one
 * code unit otherwise — the rule that keeps zero-length matches from
 * looping forever. */
static int scr_advance(const uint16_t *u, int len, int i, bool unicode) {
  if (unicode && i + 1 < len && u[i] >= 0xD800 && u[i] < 0xDC00 &&
      u[i + 1] >= 0xDC00 && u[i + 1] < 0xE000) {
    return i + 2;
  }
  return i + 1;
}

/* ── test ─────────────────────────────────────────────────────────────── */

/* ToLength(lastIndex) for exec/test on a /g or /y regex. */
static double scr_regex_to_length(double v) {
  if (v != v || v <= 0) return 0;
  if (v > 9007199254740991.0) return 9007199254740991.0;
  return floor(v);
}

static double scr_last_exec_idx = -1;
double scr_regex_last_exec_index(void) { return scr_last_exec_idx; }

/* RegExpBuiltinExec's core. On a match fills `capture` (caller-allocated) and
 * answers 1; the caller owns `u`. Stateful regexes read and write lastIndex. */
static int scr_regex_run(ScrRegex *re, const uint8_t *bc, const uint16_t *u, int len,
                         uint8_t **capture) {
  const bool stateful = (lre_get_flags(bc) & (LRE_FLAG_GLOBAL | LRE_FLAG_STICKY)) != 0;
  int start = 0;
  if (stateful) {
    double li = scr_regex_to_length(re->last_index);
    if (li > (double)len) {
      re->last_index = 0;
      scr_last_exec_idx = -1;
      return 0;
    }
    start = (int)li;
  }
  int rc = scr_exec(capture, bc, u, start, len);
  if (rc == 1) {
    const uint8_t *ubase = (const uint8_t *)u;
    scr_last_exec_idx = (double)((capture[0] - ubase) >> 1);
    if (stateful) re->last_index = (double)((capture[1] - ubase) >> 1);
  } else {
    scr_last_exec_idx = -1;
    if (stateful) re->last_index = 0;
  }
  return rc;
}

/* ── test without the engine: `^CLASS QUANT$` ─────────────────────────────
 * One ASCII character class between both anchors needs no backtracking: the
 * answer is "every byte is in the class and the length is in range". A byte of
 * a non-ASCII character is never in such a class, and it is one code unit or
 * more there too, so the UTF-8 bytes decide without the UTF-16 copy. */
typedef struct { uint64_t set[2]; size_t min, max; } ScrSimpleClass;

static void scr_class_add(ScrSimpleClass *c, unsigned lo, unsigned hi, bool icase) {
  for (unsigned x = lo; x <= hi; x++) {
    c->set[x >> 6] |= (uint64_t)1 << (x & 63);
    const unsigned other = (x | 32u) - 'a' < 26u ? x ^ 32u : x;
    if (icase) c->set[other >> 6] |= (uint64_t)1 << (other & 63);
  }
}

/* The escapes read here: \d, \w and an escaped ASCII punctuation character
 * (returned in *lit). Anything else is the engine's. */
static bool scr_class_escape(ScrSimpleClass *c, unsigned e, int *lit) {
  *lit = -1;
  if (e == 'd') { scr_class_add(c, '0', '9', false); return true; }
  if (e == 'w') {
    scr_class_add(c, '0', '9', false);
    scr_class_add(c, 'A', 'Z', false);
    scr_class_add(c, 'a', 'z', false);
    scr_class_add(c, '_', '_', false);
    return true;
  }
  if (e > ' ' && e < 127 && (e | 32u) - 'a' >= 26u && e - '0' >= 10u) { *lit = (int)e; return true; }
  return false;
}

static bool scr_simple_count(const char **p, const char *end, size_t *out) {
  const char *at = *p;
  size_t n = 0;
  while (at < end && (unsigned char)*at - '0' < 10u && n < 100000000u) n = n * 10 + (size_t)(*at++ - '0');
  if (at == *p) return false;
  *p = at;
  *out = n;
  return true;
}

/* Reads `re` as that shape. False leaves the pattern to the engine: any other
 * syntax, the g / y / m flags, and i together with u or v (their case folding
 * reaches non-ASCII characters). */
static bool scr_regex_simple_class(const ScrRegex *re, ScrSimpleClass *c) {
  const char *p = re->source->data;
  const size_t n = re->source->len;
  if (n < 4 || p[0] != '^' || p[n - 1] != '$') return false;
  bool icase = false, unicode = false;
  for (size_t i = 0; i < re->flags->len; i++) {
    const char f = re->flags->data[i];
    if (f == 'i') icase = true;
    else if (f == 'u' || f == 'v') unicode = true;
    else if (f != 's') return false;
  }
  if (icase && unicode) return false;
  const char *end = p + n - 1;
  p++;
  c->set[0] = c->set[1] = 0;
  int lit;
  if (*p == '\\') {
    /* a lone escape atom: only a class escape, not an escaped literal */
    if (p + 1 >= end || (p[1] != 'd' && p[1] != 'w') || !scr_class_escape(c, (unsigned char)p[1], &lit)) return false;
    p += 2;
  } else if (*p == '[') {
    p++;
    if (p < end && *p == '^') return false;
    for (;;) {
      if (p >= end) return false;
      unsigned lo = (unsigned char)*p;
      if (lo == ']') { p++; break; }
      /* [ and the doubled punctuators are set syntax under v */
      if (lo >= 128 || (unicode && (lo == '[' || lo == '&' || lo == '~'))) return false;
      if (lo == '\\') {
        if (p + 1 >= end || !scr_class_escape(c, (unsigned char)p[1], &lit)) return false;
        p += 2;
        if (lit < 0) {
          /* `[\d-x]` is an Annex B form: leave it */
          if (p < end && *p == '-' && p + 1 < end && p[1] != ']') return false;
          continue;
        }
        lo = (unsigned)lit;
      } else {
        p++;
      }
      unsigned hi = lo;
      if (p + 1 < end && *p == '-' && p[1] != ']') {
        hi = (unsigned char)p[1];
        if (hi >= 128 || hi == '\\' || hi < lo) return false;
        p += 2;
      }
      scr_class_add(c, lo, hi, icase);
    }
  } else {
    return false;
  }
  if (p >= end) return false;
  if (*p == '+' || *p == '*') {
    c->min = *p == '+' ? 1 : 0;
    c->max = SIZE_MAX;
    p++;
  } else if (*p == '{') {
    p++;
    if (!scr_simple_count(&p, end, &c->min)) return false;
    c->max = c->min;
    if (p < end && *p == ',') {
      p++;
      if (!scr_simple_count(&p, end, &c->max)) c->max = SIZE_MAX;
    }
    if (p >= end || *p != '}' || c->max < c->min) return false;
    p++;
  } else {
    return false;
  }
  return p == end;
}

static bool scr_simple_class_test(const ScrSimpleClass *c, const ScrStr *s) {
  if (s->len < c->min) return false;
  for (size_t i = 0; i < s->len; i++) {
    const unsigned char b = (unsigned char)s->data[i];
    if (b >= 128 || !(c->set[b >> 6] >> (b & 63) & 1)) return false;
  }
  return s->len <= c->max;
}

bool scr_regex_test(ScrRegex *re, ScrStr *s) {
  ScrSimpleClass simple;
  if (scr_regex_simple_class(re, &simple)) {
    const bool hit = scr_simple_class_test(&simple, s);
    scr_last_exec_idx = hit ? 0 : -1;
    return hit;
  }
  uint8_t *bc = scr_regex_bc(re);
  int len;
  uint16_t *u = scr_to_utf16(s, &len);
  uint8_t **capture = scr_capture_alloc(bc);
  int rc = scr_regex_run(re, bc, u, len, capture);
  free(capture);
  free(u);
  return rc == 1;
}

/* ── the `.index` side table ──────────────────────────────────────────────
 * A match result is a plain string[]; its `.index` is recorded here, keyed by
 * the array's address, so it survives every binding form (module-level, field,
 * element, return value). The array's `execidx` byte makes scr_arr_release
 * call scr_regex_idx_died, so an address is never reused with a stale entry.
 * Open addressing, linear probing, backward-shift deletion. */
/* `absent` is the row's PARTICIPATION mask: bit k set = capture group k did not participate (the row holds the absent string there,
 * where Node's slot is undefined: SEMANTICS.md 51). NULL when every group participated. Owned by the entry. */
typedef struct { ScrArr *key; double idx; uint8_t *absent; size_t nabs; ScrStr *input; char *names; size_t names_len; } ScrIdxEnt;
static ScrIdxEnt *scr_idx_tab = NULL;
static size_t scr_idx_cap = 0, scr_idx_n = 0;

static size_t scr_idx_hash(const void *p) {
  uintptr_t x = (uintptr_t)p;
  x ^= x >> 17; x *= 0x9E3779B97F4A7C15ull; x ^= x >> 29;
  return (size_t)x;
}

/* Moves the entry in (its mask is owned by the table). */
static void scr_idx_insert_raw(ScrIdxEnt e) {
  size_t i = scr_idx_hash(e.key) & (scr_idx_cap - 1);
  while (scr_idx_tab[i].key != NULL && scr_idx_tab[i].key != e.key) i = (i + 1) & (scr_idx_cap - 1);
  if (scr_idx_tab[i].key == NULL) scr_idx_n++;
  scr_idx_tab[i] = e;
}

static void scr_regex_idx_died(void *arr) {
  if (scr_idx_cap == 0) return;
  size_t i = scr_idx_hash(arr) & (scr_idx_cap - 1);
  while (scr_idx_tab[i].key != NULL && scr_idx_tab[i].key != arr) i = (i + 1) & (scr_idx_cap - 1);
  if (scr_idx_tab[i].key == NULL) return;
  free(scr_idx_tab[i].absent);
  free(scr_idx_tab[i].names);
  if (scr_idx_tab[i].input != NULL) scr_str_release(scr_idx_tab[i].input);
  scr_idx_tab[i].key = NULL;
  scr_idx_tab[i].absent = NULL;
  scr_idx_tab[i].names = NULL;
  scr_idx_tab[i].input = NULL;
  scr_idx_n--;
  size_t j = (i + 1) & (scr_idx_cap - 1);
  while (scr_idx_tab[j].key != NULL) { /* re-insert the cluster tail */
    ScrIdxEnt e = scr_idx_tab[j];
    scr_idx_tab[j].key = NULL;
    scr_idx_tab[j].absent = NULL;
    scr_idx_tab[j].names = NULL;
    scr_idx_tab[j].input = NULL;
    scr_idx_n--;
    scr_idx_insert_raw(e);
    j = (j + 1) & (scr_idx_cap - 1);
  }
}

/* Records the row's `.index` and, when some group did not participate, which ones. */
static void scr_regex_note_row(ScrArr *m, double idx, uint8_t *const *capture, int count, ScrStr *input, const uint8_t *bc) {
  if (scr_idx_n * 2 >= scr_idx_cap) {
    size_t ncap = scr_idx_cap ? scr_idx_cap * 2 : 64;
    ScrIdxEnt *old = scr_idx_tab;
    size_t ocap = scr_idx_cap;
    scr_idx_tab = calloc(ncap, sizeof *scr_idx_tab);
    if (!scr_idx_tab) scr_regex_oom();
    scr_idx_cap = ncap;
    scr_idx_n = 0;
    for (size_t i = 0; i < ocap; i++) if (old[i].key) scr_idx_insert_raw(old[i]);
    free(old);
  }
  scr_arr_idx_died_hook = scr_regex_idx_died;
  ScrIdxEnt e = { m, idx, NULL, 0, scr_str_retain(input), NULL, 0 };
  /* The group-name table (one NUL-terminated name plus the trailer per capture), copied so the entry owns it:
   * `.groups` of a printed row is rebuilt from it and the row's own elements. */
  if (lre_get_flags(bc) & LRE_FLAG_NAMED_GROUPS) {
    const char *p0 = lre_get_groupnames(bc), *p = p0;
    for (int k = 1; k < count; k++) p += strlen(p) + LRE_GROUP_NAME_TRAILER_LEN;
    e.names_len = (size_t)(p - p0);
    e.names = malloc(e.names_len ? e.names_len : 1);
    if (!e.names) scr_regex_oom();
    memcpy(e.names, p0, e.names_len);
  }
  for (int k = 0; k < count; k++) {
    if (capture[2 * k] != NULL && capture[2 * k + 1] != NULL) continue;
    if (e.absent == NULL) {
      e.nabs = (size_t)count;
      e.absent = calloc(((size_t)count + 7) / 8, 1);
      if (!e.absent) scr_regex_oom();
    }
    e.absent[k >> 3] |= (uint8_t)(1u << (k & 7));
  }
  m->execidx = 1;
  scr_idx_insert_raw(e);
}

/* Did capture group `i` of this match row NOT participate? False for an index outside the row, and for an
 * array no regex built (so a plain string[] answers false). Borrowed; never throws. */
bool scr_regex_row_absent(ScrArr *m, double i) {
  if (m == NULL || scr_idx_cap == 0 || !(i >= 0) || i != (double)(size_t)i) return false;
  size_t k = (size_t)i;
  size_t h = scr_idx_hash(m) & (scr_idx_cap - 1);
  while (scr_idx_tab[h].key != NULL) {
    if (scr_idx_tab[h].key == m) {
      const ScrIdxEnt *e = &scr_idx_tab[h];
      return e->absent != NULL && k < e->nabs && (e->absent[k >> 3] >> (k & 7) & 1u) != 0;
    }
    h = (h + 1) & (scr_idx_cap - 1);
  }
  return false;
}

double scr_regex_index_of(ScrArr *m) {
  if (m == NULL || scr_idx_cap == 0) return NAN;
  size_t i = scr_idx_hash(m) & (scr_idx_cap - 1);
  while (scr_idx_tab[i].key != NULL) {
    if (scr_idx_tab[i].key == m) return scr_idx_tab[i].idx;
    i = (i + 1) & (scr_idx_cap - 1);
  }
  return NAN;
}

/* re.exec(s): the honest string[] slice of the match (match()'s rule:
 * nonparticipating captures are ""), or NULL. */
ScrArr *scr_regex_exec(ScrStr *s, ScrRegex *re) {
  uint8_t *bc = scr_regex_bc(re);
  int len;
  uint16_t *u = scr_to_utf16(s, &len);
  uint8_t **capture = scr_capture_alloc(bc);
  int rc = scr_regex_run(re, bc, u, len, capture);
  ScrArr *out = NULL;
  if (rc == 1) {
    const uint8_t *ubase = (const uint8_t *)u;
    int count = lre_get_capture_count(bc);
    out = scr_arr_new(SCR_ELEM_STR, (size_t)count);
    for (int k = 0; k < count; k++) {
      const uint8_t *cs = capture[2 * k], *ce = capture[2 * k + 1];
      if (cs == NULL || ce == NULL) {
        scr_arr_push_ref(out, scr_str_absent());
      } else {
        scr_arr_push_ref(
            out, scr_str_from_utf16(u, (int)((cs - ubase) >> 1), (int)((ce - ubase) >> 1)));
      }
    }
    scr_regex_note_row(out, scr_last_exec_idx, capture, count, s, bc);
  }
  free(capture);
  free(u);
  return out;
}

/* ── match ────────────────────────────────────────────────────────────── */

/* s.match(re): without g, Node's exec-shaped result reduced to
 * the honest slice — a fresh string[] of [whole match, ...captures], or
 * NULL for no match (the compiler wraps the `string[] | null` union). A
 * NONPARTICIPATING capture holds "" where Node's slot is undefined
 * (truthiness tests agree; SEMANTICS.md documents the divergence). With g
 * it is the array of every match's text (below). */
ScrArr *scr_regex_match(ScrStr *s, ScrRegex *re) {
  uint8_t *bc = scr_regex_bc(re);
  const int re_flags = lre_get_flags(bc);
  if (!(re_flags & LRE_FLAG_GLOBAL)) {
    /* RegExp.prototype[Symbol.match] without g is RegExpExec: stateless for
     * a plain regex, lastIndex-driven for /y (scr_regex_run's rule). */
    return scr_regex_exec(s, re);
  }
  /* The g branch: lastIndex := 0, then every match's text (never the
   * captures, never `.index`), zero-length matches stepping one unit
   * (AdvanceStringIndex, unicode-aware). The loop ends on a failed exec,
   * which leaves lastIndex 0 — the value Node leaves. Under gy each probe
   * is anchored at lastIndex by the bytecode's sticky flag. */
  const bool unicode = (re_flags & (LRE_FLAG_UNICODE | LRE_FLAG_UNICODE_SETS)) != 0;
  int len;
  uint16_t *u = scr_to_utf16(s, &len);
  uint8_t **capture = scr_capture_alloc(bc);
  const uint8_t *ubase = (const uint8_t *)u;
  ScrArr *out = NULL;
  int pos = 0;
  while (pos <= len) {
    if (scr_exec(capture, bc, u, pos, len) != 1) break;
    const int start = (int)((capture[0] - ubase) >> 1);
    const int end = (int)((capture[1] - ubase) >> 1);
    if (out == NULL) out = scr_arr_new(SCR_ELEM_STR, 4);
    scr_arr_push_ref(out, scr_str_from_utf16(u, start, end));
    pos = end == start ? scr_advance(u, len, end, unicode) : end;
  }
  re->last_index = 0;
  scr_last_exec_idx = -1;
  free(capture);
  free(u);
  return out; /* +1, or NULL (no match): a g-match array carries no .index */
}

/* ── search ───────────────────────────────────────────────────────────── */

/* s.search(re): the first match's UTF-16 index, or -1 — Symbol.search's
 * fresh exec from position 0. lastIndex is neither read nor written in JS
 * (the spec saves and restores it), so no flag fence applies here, unlike
 * test/match: /g is irrelevant and /y anchors at 0 (libregexp's sticky
 * bytecode omits the implicit forward scan) — exactly Node. */
double scr_regex_search(ScrStr *s, ScrRegex *re) {
  uint8_t *bc = scr_regex_bc(re);
  int len;
  uint16_t *u = scr_to_utf16(s, &len);
  uint8_t **capture = scr_capture_alloc(bc);
  int rc = scr_exec(capture, bc, u, 0, len);
  double out = -1;
  if (rc == 1) out = (double)((capture[0] - (const uint8_t *)u) >> 1);
  free(capture);
  free(u);
  return out;
}

/* matchAll(re): every match as its honest slice string[] (whole match +
 * captures, nonparticipating = "" — match()'s rule) drained EAGERLY into
 * a fresh string[][]. The lazy iterator is unobservable across the
 * lowered surface: strings are immutable and the spec clones the regex at
 * the call, so nothing can perturb the drain. Non-global regexes throw
 * Node's exact TypeError (catchable — replaceAll's stance). Empty matches
 * advance one unit, unicode-aware (AdvanceStringIndex). `indices`, when
 * non-NULL, receives each match's UTF-16 start index (the row's .index —
 * the companion array the for-of-over-matchAll desugar reads). */
static ScrArr *scr_regex_match_all_core(ScrStr *s, ScrRegex *re, ScrArr *indices,
                                        bool for_replace) {
  uint8_t *bc = scr_regex_bc(re);
  int re_flags = lre_get_flags(bc);
  if (!for_replace && !(re_flags & LRE_FLAG_GLOBAL)) {
    static const char msg[] =
        "String.prototype.matchAll called with a non-global RegExp argument";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return NULL; /* callers are compiler-emitted pending checks */
  }
  bool unicode = (re_flags & (LRE_FLAG_UNICODE | LRE_FLAG_UNICODE_SETS)) != 0;
  int capture_count = lre_get_capture_count(bc);
  int len;
  uint16_t *u = scr_to_utf16(s, &len);
  uint8_t **capture = scr_capture_alloc(bc);
  const uint8_t *ubase = (const uint8_t *)u;
  ScrArr *out = scr_arr_new(SCR_ELEM_ARR, 4);
  /* The spec clones the regex WITH its lastIndex (the original is neither
   * read afterwards nor written), so the drain starts there. */
  double li = scr_regex_to_length(re->last_index);
  const bool global = (re_flags & LRE_FLAG_GLOBAL) != 0;
  const bool sticky = (re_flags & LRE_FLAG_STICKY) != 0;
  /* The replace drain (Symbol.replace): g starts at 0; non-g /y at
   * lastIndex; a plain regex at 0 and neither state nor loop. */
  if (for_replace && global) li = 0;
  if (for_replace && !global && !sticky) li = 0;
  int pos = li > (double)len ? len + 1 : (int)li;
  if (for_replace && !global && sticky && li > (double)len) re->last_index = 0;
  while (pos <= len) {
    if (scr_exec(capture, bc, u, pos, len) != 1) {
      if (for_replace && !global && sticky) re->last_index = 0;
      break;
    }
    int start = (int)((capture[0] - ubase) >> 1);
    int end = (int)((capture[1] - ubase) >> 1);
    ScrArr *row = scr_arr_new(SCR_ELEM_STR, (size_t)capture_count);
    for (int k = 0; k < capture_count; k++) {
      const uint8_t *cs = capture[2 * k], *ce = capture[2 * k + 1];
      if (cs == NULL || ce == NULL) {
        scr_arr_push_ref(row, scr_str_absent());
      } else {
        scr_arr_push_ref(
            row, scr_str_from_utf16(u, (int)((cs - ubase) >> 1), (int)((ce - ubase) >> 1)));
      }
    }
    scr_regex_note_row(row, (double)start, capture, capture_count, s, bc);
    scr_arr_push_ref(out, row);
    if (indices != NULL) scr_arr_push_f64(indices, (double)start);
    if (for_replace && !global) {
      if (sticky) re->last_index = (double)end;
      break;
    }
    pos = end == start ? scr_advance(u, len, end, unicode) : end;
  }
  if (for_replace && global) re->last_index = 0;
  free(capture);
  free(u);
  return out; /* +1 (possibly empty — Node's no-match drain is []) */
}

ScrArr *scr_regex_match_all(ScrStr *s, ScrRegex *re) {
  return scr_regex_match_all_core(s, re, NULL, false);
}

ScrArr *scr_regex_match_all_into(ScrStr *s, ScrRegex *re, ScrArr *indices) {
  return scr_regex_match_all_core(s, re, indices, false);
}

ScrArr *scr_regex_replace_rows_into(ScrStr *s, ScrRegex *re, ScrArr *indices) {
  return scr_regex_match_all_core(s, re, indices, true);
}

/* ── replace / replaceAll ─────────────────────────────────────────────── */

/* ECMA-262 GetSubstitution over the replacement TEMPLATE (function
 * replacements are frontend-fenced): $$, $&, $` and $', $1..$99 (two digits
 * win when in range — the refined ES2019 rule quickjs implements), with
 * out-of-range references left literal and unmatched groups substituting
 * empty. $<name> resolves against the pattern's named capture groups
 * (lre_get_groupnames — one NUL-terminated name per capture, "" for
 * unnamed): the first PARTICIPATING capture with that name substitutes
 * (ES2025 duplicates live in distinct alternatives, so at most one
 * participates); a nonexistent or nonparticipating name substitutes
 * empty (the spec's Get→undefined→"" path, Node-exact). When the pattern
 * has NO named groups, namedCaptures is undefined and '$<' stays literal
 * — also Node's unterminated-'$<name' answer either way. The template is
 * scanned byte-wise: every '$' directive is ASCII, and UTF-8 continuation
 * bytes can never alias it. */
static void scr_put_substitution(ScrJsonBuf *b, const uint16_t *u, int len,
                                  int start, int end, uint8_t **capture,
                                  int capture_count, const char *groupnames,
                                  const ScrStr *rep) {
  const uint8_t *ubase = (const uint8_t *)u;
  size_t i = 0;
  while (i < rep->len) {
    char c = rep->data[i];
    if (c != '$' || i + 1 >= rep->len) {
      scr_jb_putc(b, c);
      i++;
      continue;
    }
    char c1 = rep->data[i + 1];
    if (c1 == '$') {
      scr_jb_putc(b, '$');
      i += 2;
    } else if (c1 == '&') {
      scr_jb_put_utf16(b, u, start, end);
      i += 2;
    } else if (c1 == '`') {
      scr_jb_put_utf16(b, u, 0, start);
      i += 2;
    } else if (c1 == '\'') {
      scr_jb_put_utf16(b, u, end, len);
      i += 2;
    } else if (c1 >= '0' && c1 <= '9') {
      int k = c1 - '0';
      size_t adv = 2;
      if (i + 2 < rep->len && rep->data[i + 2] >= '0' && rep->data[i + 2] <= '9') {
        int k1 = k * 10 + (rep->data[i + 2] - '0');
        if (k1 >= 1 && k1 < capture_count) {
          k = k1;
          adv = 3;
        }
      }
      if (k >= 1 && k < capture_count) {
        const uint8_t *cs = capture[2 * k], *ce = capture[2 * k + 1];
        if (cs && ce) {
          scr_jb_put_utf16(b, u, (int)((cs - ubase) >> 1), (int)((ce - ubase) >> 1));
        }
        i += adv;
      } else {
        /* Out of range: the '$' is literal (the digits re-scan verbatim). */
        scr_jb_putc(b, '$');
        i++;
      }
    } else if (c1 == '<' && groupnames != NULL) {
      /* $<name>: scan for '>'; absent, the '$' is literal (the rest
       * re-scans verbatim — GetSubstitution's not-found answer). */
      size_t gt = i + 2;
      while (gt < rep->len && rep->data[gt] != '>') gt++;
      if (gt >= rep->len) {
        scr_jb_putc(b, '$');
        i++;
        continue;
      }
      const char *name = rep->data + i + 2;
      size_t name_len = gt - (i + 2);
      const char *p = groupnames; /* capture_count-1 entries: name NUL scope */
      for (int k = 1; k < capture_count; k++) {
        size_t glen = strlen(p);
        if (glen == name_len && memcmp(p, name, name_len) == 0) {
          const uint8_t *cs = capture[2 * k], *ce = capture[2 * k + 1];
          if (cs && ce) {
            scr_jb_put_utf16(b, u, (int)((cs - ubase) >> 1), (int)((ce - ubase) >> 1));
            break; /* at most one duplicate participates */
          }
        }
        p += glen + LRE_GROUP_NAME_TRAILER_LEN;
      }
      i = gt + 1;
    } else {
      scr_jb_putc(b, '$');
      i++;
    }
  }
}

/* The shared match loop (the shape of quickjs's JS_RegExpDelete): search
 * from `pos`, copy the gap, emit the substitution, continue from the match
 * end when global — advancing zero-length matches per AdvanceStringIndex. */
/* A pattern that is a run of plain ASCII bytes (no metacharacter, no escape) under flags that do not fold case (no i) and do not anchor at lastIndex (no y)
 * matches exactly where the same bytes occur in the subject. UTF-8 never carries an ASCII byte inside a multi-byte sequence, so a byte search over the stored
 * subject is exact. 'a'-'z', 'A'-'Z', digits, and a few punctuation marks that are not syntax outside a class qualify. */
static bool scr_literal_pattern(const ScrRegex *re) {
  const ScrRegex *p = re->proto ? re->proto : re;
  const ScrStr *src = p->source, *fl = p->flags;
  if (src->len == 0 || src->len > 16) return false;
  for (size_t i = 0; i < fl->len; i++) if (fl->data[i] == 'i' || fl->data[i] == 'y') return false;
  for (size_t i = 0; i < src->len; i++) {
    unsigned char c = (unsigned char)src->data[i];
    bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '=' || c == ',' || c == ':' ||
              c == ';' || c == '@' || c == '#' || c == '%' || c == '&' || c == '~' || c == '!' || c == '<' || c == '>' || c == '"' || c == '\'' || c == ' ' || c == '/';
    if (!ok) return false;
  }
  return true;
}

/* The first occurrence of `nd` (nlen >= 1) in `hay`, or NULL: memchr on the first byte, memcmp of the rest (memmem is not portable to the Windows target). */
static const char *scr_bytes_find(const char *hay, size_t hlen, const char *nd, size_t nlen) {
#ifdef SCR_OBJ_PLANT_BUG
  if (SCR_OBJ_PLANT_BUG == 20) return NULL; /* the planted defect: a literal pattern is never found, so a replace that has matches returns its subject */
#endif
  const char *p = hay, *end = hay + hlen;
  while (hlen >= nlen && (p = (const char *)memchr(p, nd[0], (size_t)(end - p) - (nlen - 1))) != NULL) {
    if (memcmp(p + 1, nd + 1, nlen - 1) == 0) return p;
    p++;
    hlen = (size_t)(end - p);
  }
  return NULL;
}

static ScrStr *scr_replace_impl(ScrStr *s, ScrRegex *re, ScrStr *rep) {
  /* A pure-literal pattern is answered on the stored bytes. No occurrence: the result is the subject itself (+1). Occurrences and a replacement with no '$'
   * directive: the subject with each occurrence (the first only without /g) swapped for the replacement bytes. Both skip the UTF-16 conversion, the capture
   * buffer and the engine. The global flag still leaves lastIndex 0, as the engine path does. */
  if (scr_literal_pattern(re)) {
    const ScrRegex *pr = re->proto ? re->proto : re;
    const ScrStr *src = pr->source;
    bool g = false;
    for (size_t i = 0; i < pr->flags->len; i++) if (pr->flags->data[i] == 'g') { g = true; break; }
    const char *hit = scr_bytes_find(s->data, s->len, src->data, src->len);
    if (hit == NULL || memchr(rep->data, '$', rep->len) == NULL) {
      if (g) re->last_index = 0;
      if (hit == NULL) return scr_str_retain(s);
      ScrJsonBuf b;
      scr_jb_init(&b);
      const char *cur = s->data, *end = s->data + s->len;
      while (hit != NULL) {
        scr_jb_put_part(&b, s, (size_t)(cur - s->data), (size_t)(hit - s->data));
        scr_jb_put_part(&b, rep, 0, rep->len);
        cur = hit + src->len;
        hit = g ? scr_bytes_find(cur, (size_t)(end - cur), src->data, src->len) : NULL;
      }
      scr_jb_put_part(&b, s, (size_t)(cur - s->data), (size_t)(end - s->data));
      return scr_jb_finish_halves(&b);
    }
  }
  uint8_t *bc = scr_regex_bc(re);
  int re_flags = lre_get_flags(bc);
  bool global = (re_flags & LRE_FLAG_GLOBAL) != 0;
  bool unicode = (re_flags & (LRE_FLAG_UNICODE | LRE_FLAG_UNICODE_SETS)) != 0;
  int capture_count = lre_get_capture_count(bc);
  const char *groupnames = lre_get_groupnames(bc);
  int len;
  uint16_t *u = scr_to_utf16(s, &len);
  uint8_t **capture = scr_capture_alloc(bc);
  const uint8_t *ubase = (const uint8_t *)u;
  ScrJsonBuf b;
  scr_jb_init(&b);
  const bool sticky = (re_flags & LRE_FLAG_STICKY) != 0;
  int next = 0, pos = 0;
  /* RegExp.prototype[Symbol.replace]: g resets lastIndex to 0 and leaves it
   * 0 (the final failed exec); a sticky non-global regex runs ONE exec from
   * lastIndex and stores the match end (0 on failure) — scr_regex_run's
   * rule. A plain regex never touches lastIndex. */
  if (!global && sticky) {
    double li = scr_regex_to_length(re->last_index);
    if (li > (double)len) {
      re->last_index = 0;
      pos = len + 1;
    } else {
      pos = (int)li;
    }
  }
  while (pos <= len) {
    if (scr_exec(capture, bc, u, pos, len) != 1) {
      if (!global && sticky) re->last_index = 0;
      break;
    }
    int start = (int)((capture[0] - ubase) >> 1);
    int end = (int)((capture[1] - ubase) >> 1);
    scr_jb_put_utf16(&b, u, next, start);
    scr_put_substitution(&b, u, len, start, end, capture, capture_count, groupnames, rep);
    next = end;
    if (!global) {
      if (sticky) re->last_index = (double)end;
      break;
    }
    pos = end == start ? scr_advance(u, len, end, unicode) : end;
  }
  if (global) re->last_index = 0;
  scr_jb_put_utf16(&b, u, next, len);
  free(capture);
  free(u);
  return scr_jb_finish_halves(&b);
}

ScrStr *scr_regex_replace(ScrStr *s, ScrRegex *re, ScrStr *rep) {
  return scr_replace_impl(s, re, rep);
}

ScrStr *scr_regex_replace_all(ScrStr *s, ScrRegex *re, ScrStr *rep) {
  if (!(lre_get_flags(scr_regex_bc(re)) & LRE_FLAG_GLOBAL)) {
    /* Node's exact TypeError — a real instance now: catch bindings narrow
     * it and e.message carries V8's text byte-for-byte. */
    static const char msg[] =
        "String.prototype.replaceAll called with a non-global RegExp argument";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return NULL; /* callers are compiler-emitted pending checks */
  }
  return scr_replace_impl(s, re, rep);
}

/* ── split ────────────────────────────────────────────────────────────── */

ScrArr *scr_regex_split(ScrStr *s, ScrRegex *re) {
  uint8_t *bc = scr_regex_bc(re);
  /* JS splices every capture group's value into the result after each
   * piece. A nonparticipating group is the ABSENT string (empty, but its
   * identity is Node's undefined: scr_str_absent). */
  const int capture_count = lre_get_capture_count(bc);
  int re_flags = lre_get_flags(bc);
  bool unicode = (re_flags & (LRE_FLAG_UNICODE | LRE_FLAG_UNICODE_SETS)) != 0;
  bool sticky = (re_flags & LRE_FLAG_STICKY) != 0;
  int len;
  uint16_t *u = scr_to_utf16(s, &len);
  uint8_t **capture = scr_capture_alloc(bc);
  const uint8_t *ubase = (const uint8_t *)u;
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, 0);

  /* ECMA-262 22.2.6.14 (Symbol.split, no limit). The spec probes every
   * position with a sticky matcher; for non-sticky patterns a forward
   * SEARCH from q is equivalent (the earliest match position >= q is the
   * first probe that would succeed) and one exec replaces the per-position
   * loop. A genuinely sticky pattern keeps the spec's probe-and-advance. */
  if (len == 0) {
    /* Empty subject: one probe — a match yields [], no match yields [""]. */
    if (scr_exec(capture, bc, u, 0, len) != 1) {
      scr_arr_push_ref(out, scr_str_new("", 0));
    }
    free(capture);
    free(u);
    return out;
  }
  int p = 0, q = 0;
  while (q < len) {
    if (scr_exec(capture, bc, u, q, len) != 1) {
      if (!sticky) break; /* no match anywhere right of q */
      q = scr_advance(u, len, q, unicode);
      continue;
    }
    int start = (int)((capture[0] - ubase) >> 1);
    int end = (int)((capture[1] - ubase) >> 1);
    if (start >= len) break; /* the spec never probes position len */
    if (end == p) {
      /* Zero-length match adjacent to the previous split point: advance
       * (start == q == p here — the search cannot skip a match). */
      q = scr_advance(u, len, start, unicode);
    } else {
      scr_arr_push_ref(out, scr_str_from_utf16(u, p, start));
      for (int k = 1; k < capture_count; k++) {
        const uint8_t *cs = capture[2 * k], *ce = capture[2 * k + 1];
        if (cs == NULL || ce == NULL) {
          scr_arr_push_ref(out, scr_str_absent());
        } else {
          scr_arr_push_ref(
              out, scr_str_from_utf16(u, (int)((cs - ubase) >> 1), (int)((ce - ubase) >> 1)));
        }
      }
      p = end;
      q = p;
    }
  }
  scr_arr_push_ref(out, scr_str_from_utf16(u, p, len));
  free(capture);
  free(u);
  return out;
}

/* ── String.prototype.toLowerCase / toUpperCase (the static path) ──────
 * ECMA-262 Default Case Conversion via the vendored libunicode's
 * lre_case_conv — the exact tables and algorithm the engine's own
 * String.prototype methods run (quickjs.c's js_string_toLowerCase), the
 * context-sensitive Greek final-sigma rule included. Lives HERE, not in
 * scr_string.c, because it needs libunicode: the compiler sets the lre
 * link flag for case-conversion sites exactly like regex nodes, so
 * case-free (and regex-free) programs keep their historical link line.
 * Node runs full ICU case mapping, but for the locale-independent
 * toLowerCase/toUpperCase the two agree — ICU's locale tailorings
 * (Turkish/Azeri dotted I, Lithuanian accent handling) apply only to
 * toLocaleLowerCase with an explicit locale, which stays fenced. The
 * receiver is BORROWED; the result is a fresh +1 string. */

/* Decode the code point at p (well-formed UTF-8); *adv gets the length. */
static uint32_t scr_case_decode(const char *p, size_t *adv) {
  unsigned char c = (unsigned char)p[0];
  if (c < 0x80) {
    *adv = 1;
    return c;
  }
  if (c < 0xE0) {
    *adv = 2;
    return ((uint32_t)(c & 0x1F) << 6) | ((unsigned char)p[1] & 0x3F);
  }
  if (c < 0xF0) {
    *adv = 3;
    return ((uint32_t)(c & 0x0F) << 12) |
           ((uint32_t)((unsigned char)p[1] & 0x3F) << 6) |
           ((unsigned char)p[2] & 0x3F);
  }
  *adv = 4;
  return ((uint32_t)(c & 0x07) << 18) |
         ((uint32_t)((unsigned char)p[1] & 0x3F) << 12) |
         ((uint32_t)((unsigned char)p[2] & 0x3F) << 6) |
         ((unsigned char)p[3] & 0x3F);
}

/* Step back one code point from *off (> 0) and decode it. */
static uint32_t scr_case_prev(const ScrStr *s, size_t *off) {
  size_t i = *off;
  do {
    i--;
  } while (i > 0 && ((unsigned char)s->data[i] & 0xC0) == 0x80);
  *off = i;
  size_t adv;
  return scr_case_decode(s->data + i, &adv);
}

/* Unicode Final_Sigma: Σ is preceded by a cased letter (after skipping
 * case-ignorable characters) and NOT followed by one — quickjs.c's
 * test_final_sigma over the UTF-8 storage. `next_off` is the byte offset
 * just past the sigma. */
static bool scr_final_sigma(const ScrStr *s, size_t sigma_off, size_t next_off) {
  size_t k = sigma_off;
  uint32_t c1;
  for (;;) {
    if (k == 0) return false; /* nothing cased before C */
    c1 = scr_case_prev(s, &k);
    if (!lre_is_case_ignorable(c1)) break;
  }
  if (!lre_is_cased(c1)) return false;
  k = next_off;
  for (;;) {
    if (k >= s->len) return true;
    size_t adv;
    c1 = scr_case_decode(s->data + k, &adv);
    k += adv;
    if (!lre_is_case_ignorable(c1)) break;
  }
  return !lre_is_cased(c1);
}

/* Append one code point as UTF-8 (case results never mint surrogates). */
static void scr_case_put_cp(ScrJsonBuf *b, uint32_t cp) {
  if (cp < 0x80) {
    scr_jb_putc(b, (char)cp);
  } else if (cp < 0x800) {
    scr_jb_putc(b, (char)(0xC0 | (cp >> 6)));
    scr_jb_putc(b, (char)(0x80 | (cp & 0x3F)));
  } else if (cp < 0x10000) {
    scr_jb_putc(b, (char)(0xE0 | (cp >> 12)));
    scr_jb_putc(b, (char)(0x80 | ((cp >> 6) & 0x3F)));
    scr_jb_putc(b, (char)(0x80 | (cp & 0x3F)));
  } else {
    scr_jb_putc(b, (char)(0xF0 | (cp >> 18)));
    scr_jb_putc(b, (char)(0x80 | ((cp >> 12) & 0x3F)));
    scr_jb_putc(b, (char)(0x80 | ((cp >> 6) & 0x3F)));
    scr_jb_putc(b, (char)(0x80 | (cp & 0x3F)));
  }
}

static ScrStr *scr_str_case_conv(const ScrStr *s, int to_lower) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  uint32_t res[LRE_CC_RES_LEN_MAX];
  for (size_t i = 0; i < s->len;) {
    size_t adv;
    uint32_t c = scr_case_decode(s->data + i, &adv);
    int l;
    if (c == 0x3a3 && to_lower && scr_final_sigma(s, i, i + adv)) {
      res[0] = 0x3c2; /* final sigma */
      l = 1;
    } else {
      l = lre_case_conv(res, c, to_lower);
    }
    i += adv;
    for (int j = 0; j < l; j++) scr_case_put_cp(&b, res[j]);
  }
  return scr_jb_finish(&b);
}

ScrStr *scr_str_to_lower(const ScrStr *s) { return scr_str_case_conv(s, 1); }
ScrStr *scr_str_to_upper(const ScrStr *s) { return scr_str_case_conv(s, 0); }
/* ── toLocaleLowerCase / toLocaleUpperCase with a locale ──────────────────────────────────────────────────────────────────────
 * Node (ICU) maps case per language only for tr and az (lower and upper), lt (lower, and the dot removal of upper) and el
 * (upper); every other well-formed tag maps like the root. A tag that is not structurally valid throws Node's RangeError. */
#include "scr_ccc_data.h"

static int scr_ccc_of(uint32_t cp) {
  if (cp < 0x300) return 0;
  long lo = 0, hi = SCR_COLL_NCCC - 1, best = -1;
  while (lo <= hi) {
    long mid = (lo + hi) >> 1;
    if (scr_coll_ccc_start[mid] <= cp) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return best >= 0 && cp <= scr_coll_ccc_end[best] ? scr_coll_ccc_val[best] : 0;
}
static bool scr_soft_dotted(uint32_t cp) {
  for (long i = 0; i < SCR_COLL_NSD; i++) if (cp >= scr_coll_sd_start[i] && cp <= scr_coll_sd_end[i]) return true;
  return false;
}
static bool scr_loc_alpha(char c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'); }
static bool scr_loc_digit(char c) { return c >= '0' && c <= '9'; }
static bool scr_loc_alnum(char c) { return scr_loc_alpha(c) || scr_loc_digit(c); }

/* The language class of one BCP 47 tag: 0 root, 1 tr/az, 2 lt, 3 el; -1 when the tag is not structurally valid
 * (ECMA-402 IsStructurallyValidLanguageTag). */
static int scr_case_locale_class(const char *t, size_t n) {
  /* -1: V8's own structure check fails ("Incorrect locale information provided"); -2: it passes and ICU's strict parse fails
   * ("Invalid language tag: <tag>"): a trailing hyphen, a repeated variant or singleton, a singleton with no value. */
  size_t st[40], ln[40];
  int cnt = 0;
  size_t b = 0;
  bool trailing = false;
  if (n == 0) return -1;
  for (size_t i = 0; i <= n; i++) {
    if (i == n || t[i] == '-') {
      if (i == b) { if (i == n && cnt > 0) { trailing = true; break; } return -1; }
      if (i - b > 8 || cnt >= 40) return -1;
      st[cnt] = b; ln[cnt] = i - b; cnt++;
      b = i + 1;
    } else if (!scr_loc_alnum(t[i])) {
      return -1;
    }
  }
  const int bad = trailing ? -2 : 0;
  size_t l0 = ln[0];
  if (!((l0 >= 2 && l0 <= 3) || (l0 >= 5 && l0 <= 8))) return -1;
  for (size_t k = 0; k < l0; k++) if (!scr_loc_alpha(t[st[0] + k])) return -1;
  char lang[9];
  for (size_t k = 0; k < l0; k++) lang[k] = (char)(t[st[0] + k] | 0x20);
  lang[l0] = 0;
  int idx = 1;
  if (idx < cnt && ln[idx] == 4) {
    bool ok = true;
    for (int k = 0; k < 4; k++) if (!scr_loc_alpha(t[st[idx] + k])) ok = false;
    if (ok) idx++;
  }
  if (idx < cnt && ((ln[idx] == 2 && scr_loc_alpha(t[st[idx]]) && scr_loc_alpha(t[st[idx] + 1])) ||
                    (ln[idx] == 3 && scr_loc_digit(t[st[idx]]) && scr_loc_digit(t[st[idx] + 1]) && scr_loc_digit(t[st[idx] + 2])))) idx++;
  int nv = 0, dup = 0;
  size_t vs[40], vl[40];
  while (idx < cnt && ((ln[idx] >= 5 && ln[idx] <= 8) || (ln[idx] == 4 && scr_loc_digit(t[st[idx]])))) {
    for (int k = 0; k < nv; k++)
      if (vl[k] == ln[idx]) {
        bool same = true;
        for (size_t q = 0; q < vl[k]; q++) if ((t[vs[k] + q] | 0x20) != (t[st[idx] + q] | 0x20)) same = false;
        if (same) dup = -2;
      }
    vs[nv] = st[idx]; vl[nv] = ln[idx]; nv++;
    idx++;
  }
  int ext = 0;
  char seen[40];
  int nseen = 0;
  while (idx < cnt) {
    if (ln[idx] != 1) return -1;
    char sg = (char)(t[st[idx]] | 0x20);
    if (sg == 'x') {
      if (idx + 1 >= cnt) ext = -2;
      idx = cnt;
      break;
    }
    for (int k = 0; k < nseen; k++) if (seen[k] == sg) ext = -2;
    seen[nseen++] = sg;
    idx++;
    int have = 0;
    while (idx < cnt && ln[idx] >= 2) { idx++; have++; }
    if (have == 0) ext = -2;
  }
  if (bad || dup || ext) return -2;
  if (strcmp(lang, "tr") == 0 || strcmp(lang, "az") == 0 || strcmp(lang, "tur") == 0 || strcmp(lang, "aze") == 0) return 1;
  if (strcmp(lang, "lt") == 0 || strcmp(lang, "lit") == 0) return 2;
  if (strcmp(lang, "el") == 0 || strcmp(lang, "ell") == 0) return 3;
  return 0;
}

static void scr_loc_put(ScrJsonBuf *b, const uint32_t *cps, int n) { for (int j = 0; j < n; j++) scr_case_put_cp(b, cps[j]); }

/* cls: 1 tr/az, 2 lt, 3 el; `s` the subject. Contexts follow SpecialCasing.txt (After_I, Before_Dot, More_Above, After_Soft_Dotted). */
static ScrStr *scr_str_case_conv_locale(const ScrStr *s, int to_lower, int cls) {
  size_t n = 0;
  uint32_t *cp = malloc(sizeof(uint32_t) * (s->len + 1));
  size_t *off = malloc(sizeof(size_t) * (s->len + 2));
  if (!cp || !off) abort();
  for (size_t i = 0; i < s->len;) {
    size_t adv;
    off[n] = i;
    cp[n++] = scr_case_decode(s->data + i, &adv);
    i += adv;
  }
  off[n] = s->len;
  ScrJsonBuf b;
  scr_jb_init(&b);
  uint32_t res[LRE_CC_RES_LEN_MAX];
  for (size_t i = 0; i < n; i++) {
    uint32_t c = cp[i];
    if (cls == 1) {
      if (to_lower) {
        if (c == 0x130) { scr_jb_putc(&b, 'i'); continue; }
        if (c == 0x307) { /* After_I */
          bool afterI = false;
          for (size_t j = i; j-- > 0;) { int cc = scr_ccc_of(cp[j]); if (cc == 0 || cc == 230) { afterI = cp[j] == 0x49; break; } }
          if (afterI) continue;
        }
        if (c == 0x49) { /* Before_Dot */
          bool dot = false;
          for (size_t k = i + 1; k < n; k++) { int cc = scr_ccc_of(cp[k]); if (cc == 0 || cc == 230) { dot = cp[k] == 0x307 && cc == 230; break; } }
          if (dot) { scr_jb_putc(&b, 'i'); continue; }
          scr_case_put_cp(&b, 0x131);
          continue;
        }
      } else if (c == 'i') { scr_case_put_cp(&b, 0x130); continue; }
    } else if (cls == 2) {
      if (to_lower) {
        bool moreAbove = false;
        if (c == 0x49 || c == 0x4A || c == 0x12E) {
          for (size_t k = i + 1; k < n; k++) { int cc = scr_ccc_of(cp[k]); if (cc == 230) { moreAbove = true; break; } if (cc == 0) break; }
        }
        if (moreAbove) { uint32_t r[2] = { c == 0x49 ? 0x69u : c == 0x4A ? 0x6Au : 0x12Fu, 0x307 }; scr_loc_put(&b, r, 2); continue; }
        if (c == 0xCC) { uint32_t r[3] = { 0x69, 0x307, 0x300 }; scr_loc_put(&b, r, 3); continue; }
        if (c == 0xCD) { uint32_t r[3] = { 0x69, 0x307, 0x301 }; scr_loc_put(&b, r, 3); continue; }
        if (c == 0x128) { uint32_t r[3] = { 0x69, 0x307, 0x303 }; scr_loc_put(&b, r, 3); continue; }
      } else if (c == 0x307) { /* After_Soft_Dotted */
        bool drop = false;
        for (size_t j = i; j-- > 0;) { int cc = scr_ccc_of(cp[j]); if (cc == 230) break; if (cc == 0) { drop = scr_soft_dotted(cp[j]); break; } }
        if (drop) continue;
      }
    }
    int l;
    if (c == 0x3a3 && to_lower && scr_final_sigma(s, off[i], off[i + 1])) { res[0] = 0x3c2; l = 1; }
    else l = lre_case_conv(res, c, to_lower);
    scr_loc_put(&b, res, l);
  }
  free(cp);
  free(off);
  return scr_jb_finish(&b);
}

/* Greek upper case (locale el), ICU's GreekUpper: every accent and breathing goes, a dialytika stays (precomposed on iota and
 * upsilon), a ypogegrammeni becomes a following iota, and an eta that carried an accent keeps its tonos at the end of a word
 * (a word is over when no cased letter follows). An iota or upsilon with no mark of its own that follows an accented vowel gets
 * a dialytika (so the pair is not read as a diphthong). */
static void *scr_greek_realloc(void *opaque, void *ptr, size_t size) { (void)opaque; return realloc(ptr, size); }

static bool scr_greek_mark(uint32_t c) {
  return c == 0x300 || c == 0x301 || c == 0x302 || c == 0x303 || c == 0x304 || c == 0x306 || c == 0x308 || c == 0x311 || c == 0x313 || c == 0x314 || c == 0x342 || c == 0x343 || c == 0x344 || c == 0x345;
}
/* The base letter of cp when it is a Greek letter (any precomposed form included), with the marks its decomposition carries. */
static uint32_t scr_greek_base(uint32_t cp, uint32_t *marks, int *nm) {
  *nm = 0;
  if (!((cp >= 0x370 && cp <= 0x3ff) || (cp >= 0x1f00 && cp <= 0x1fff) || cp == 0x2126)) return 0;
  uint32_t src[1] = { cp };
  uint32_t *dst = NULL;
  int n = unicode_normalize(&dst, src, 1, UNICODE_NFD, NULL, scr_greek_realloc);
  if (n < 1) { free(dst); return 0; }
  uint32_t b = dst[0];
  for (int k = 1; k < n && *nm < 8; k++) marks[(*nm)++] = dst[k];
  free(dst);
  if ((b >= 0x391 && b <= 0x3a9 && b != 0x3a2) || (b >= 0x3b1 && b <= 0x3c9) || b == 0x3d2) return b;
  *nm = 0;
  for (long i = 0; i < SCR_COLL_NGK; i++)
    if (cp >= scr_coll_gk_start[i] && cp <= scr_coll_gk_end[i]) return cp; /* another Greek letter (archaic, a variant): its marks go too, the case mapping is the root's */
  return 0;
}
static bool scr_greek_vowel(uint32_t b) {
  switch (b) {
    case 0x391: case 0x395: case 0x397: case 0x399: case 0x39f: case 0x3a5: case 0x3a9:
    case 0x3b1: case 0x3b5: case 0x3b7: case 0x3b9: case 0x3bf: case 0x3c5: case 0x3c9:
    case 0x3f5: /* the lunate epsilon symbol is an epsilon for the diphthong rule */ return true;
    default: return false;
  }
}

static ScrStr *scr_str_greek_upper(const ScrStr *s) {
  size_t n = 0;
  uint32_t *cp = malloc(sizeof(uint32_t) * (s->len + 1));
  if (!cp) abort();
  for (size_t i = 0; i < s->len;) { size_t adv; cp[n++] = scr_case_decode(s->data + i, &adv); i += adv; }
  ScrJsonBuf b;
  scr_jb_init(&b);
  uint32_t res[LRE_CC_RES_LEN_MAX];
  bool prev_accented_vowel = false, prev_accent_precomposed = false;
  for (size_t i = 0; i < n;) {
    uint32_t marks[16];
    int nm;
    uint32_t base = scr_greek_base(cp[i], marks, &nm);
    if (base == 0) {
      prev_accented_vowel = false;
      int l = lre_case_conv(res, cp[i], 0);
      for (int j = 0; j < l; j++) scr_case_put_cp(&b, res[j]);
      i++;
      continue;
    }
    size_t k = i + 1;
    while (k < n && scr_greek_mark(cp[k]) && nm < 14) { marks[nm++] = cp[k]; k++; }
    bool accent = false, dial = false, macron = false;
    int ypo = 0;
    for (int m = 0; m < nm; m++) {
      if (marks[m] == 0x300 || marks[m] == 0x301 || marks[m] == 0x302 || marks[m] == 0x303 || marks[m] == 0x311 || marks[m] == 0x342 || marks[m] == 0x344) accent = true;
      if (marks[m] == 0x308 || marks[m] == 0x344) dial = true;
      if (marks[m] == 0x345) ypo++;
      if (marks[m] == 0x304 || marks[m] == 0x306) macron = true;
    }
    uint32_t up[LRE_CC_RES_LEN_MAX];
    const int ul = lre_case_conv(up, base, 0);
    const bool letter = (base >= 0x391 && base <= 0x3a9 && base != 0x3a2) || (base >= 0x3b1 && base <= 0x3c9) || base == 0x3d2;
    uint32_t u = up[0];
    bool vowel = scr_greek_vowel(base);
    int own_marks = 0; /* marks of the cluster's own (possibly precomposed) first character */
    bool own_dial = false, own_accent = false;
    {
      uint32_t m2[16];
      int n2;
      (void)scr_greek_base(cp[i], m2, &n2);
      own_marks = n2;
      for (int m = 0; m < n2; m++) {
        if (m2[m] == 0x308 || m2[m] == 0x344) own_dial = true;
        if (m2[m] == 0x300 || m2[m] == 0x301 || m2[m] == 0x302 || m2[m] == 0x303 || m2[m] == 0x311 || m2[m] == 0x342 || m2[m] == 0x344) own_accent = true;
      }
    }
    uint32_t keep_mark = 0;
    bool added_dial = false;
    if (u == 0x397 && accent && ypo == 0) {
      bool cased_follows = false, cased_before = false;
      for (size_t q = k; q < n; q++) {
        if (lre_is_case_ignorable(cp[q])) continue;
        cased_follows = lre_is_cased(cp[q]);
        break;
      }
      for (size_t q = i; q-- > 0;) {
        if (lre_is_case_ignorable(cp[q])) continue;
        cased_before = lre_is_cased(cp[q]);
        break;
      }
      if (!cased_follows && !cased_before) {
        if (own_accent) u = 0x389;
        else keep_mark = 0x301;
      }
    }
    if (u == 0x3d2 || (dial && u != 0x399 && u != 0x3a5)) {
      scr_case_put_cp(&b, u);
      if (dial) scr_case_put_cp(&b, 0x308);
      if (keep_mark != 0) scr_case_put_cp(&b, keep_mark);
    } else if ((u == 0x399 || u == 0x3a5) && own_dial) {
      scr_case_put_cp(&b, u == 0x399 ? 0x3aa : 0x3ab);
    } else if ((u == 0x399 || u == 0x3a5) && (prev_accented_vowel || dial)) {
      /* the pair is no diphthong (or the dialytika is its own combining mark): precomposed after an accent written precomposed */
      if (prev_accented_vowel && prev_accent_precomposed) scr_case_put_cp(&b, u == 0x399 ? 0x3aa : 0x3ab);
      else { scr_case_put_cp(&b, u); scr_case_put_cp(&b, 0x308); }
      added_dial = prev_accented_vowel && prev_accent_precomposed;
    } else if (!letter) {
      for (int j = 0; j < ul; j++) scr_case_put_cp(&b, up[j]);
    } else {
      scr_case_put_cp(&b, u);
      if (keep_mark != 0) scr_case_put_cp(&b, keep_mark);
    }
    prev_accent_precomposed = own_accent;
    for (int y = 0; y < ypo; y++) scr_case_put_cp(&b, 0x399);
    prev_accented_vowel = vowel && accent && !own_dial && !added_dial;
    i = k;
  }
  free(cp);
  return scr_jb_finish(&b);
}

/* The language class of a tag string: a negative answer leaves Node's RangeError pending. */
int scr_case_locale_of(const ScrStr *tag) {
  int cls = scr_case_locale_class(tag->data, tag->len);
  if (cls == -1) {
    static const char msg[] = "Incorrect locale information provided";
    scr_throw_error_msg(SCR_ERR_RANGE, msg, sizeof msg - 1);
  } else if (cls == -2) {
    char buf[256];
    size_t k = 0;
    static const char pre[] = "Invalid language tag: ";
    memcpy(buf, pre, sizeof pre - 1);
    k = sizeof pre - 1;
    for (size_t i = 0; i < tag->len && k < sizeof buf - 1; i++) { char c = tag->data[i]; buf[k++] = (c >= 'A' && c <= 'Z') ? (char)(c | 0x20) : c; }
    scr_throw_error_msg(SCR_ERR_RANGE, buf, k);
  }
  return cls;
}

/* s.toLocaleLowerCase(tag) / s.toLocaleUpperCase(tag) for one tag: +1, or NULL with the RangeError pending. */
ScrStr *scr_str_to_locale_case(const ScrStr *s, const ScrStr *tag, int to_lower) {
  int cls = scr_case_locale_of(tag);
  if (cls < 0) return NULL;
  if (cls == 0 || (cls == 3 && to_lower)) return to_lower ? scr_str_to_lower(s) : scr_str_to_upper(s);
  if (cls == 3) return scr_str_greek_upper(s);
  return scr_str_case_conv_locale(s, to_lower, cls);
}

__attribute__((constructor)) static void scr_regex_install_case_hook(void) { scr_dyn_str_case_hook = scr_str_case_conv; }

/* ── String.prototype.normalize (the static path) ────────────────────────
 * ECMA-262 String.prototype.normalize over the vendored libunicode's
 * unicode_normalize (the same decomposition, combining-class and
 * composition tables quickjs.c's own normalize runs). Lives here for the
 * same reason as the case conversion above: it needs libunicode, and the
 * compiler sets the lre link flag for normalize sites. An invalid form
 * throws Node's catchable RangeError through the exception cell and
 * answers NULL; the emitter's pending check after the call delivers it.
 * Borrows s and form; the result is a fresh +1 string. */
static void *scr_norm_realloc(void *opaque, void *ptr, size_t size) {
  (void)opaque;
  if (size == 0) {
    free(ptr);
    return NULL;
  }
  void *p = realloc(ptr, size);
  if (!p) abort();
  return p;
}

static int scr_norm_form_is(const ScrStr *form, const char *name) {
  size_t n = strlen(name);
  return form->len == n && memcmp(form->data, name, n) == 0;
}

ScrStr *scr_str_normalize(const ScrStr *s, const ScrStr *form) {
  int nt;
  if (scr_norm_form_is(form, "NFC")) nt = UNICODE_NFC;
  else if (scr_norm_form_is(form, "NFD")) nt = UNICODE_NFD;
  else if (scr_norm_form_is(form, "NFKC")) nt = UNICODE_NFKC;
  else if (scr_norm_form_is(form, "NFKD")) nt = UNICODE_NFKD;
  else {
    static const char msg[] = "The normalization form should be one of NFC, NFD, NFKC, NFKD.";
    scr_throw_error_msg(SCR_ERR_RANGE, msg, sizeof msg - 1);
    return NULL;
  }
  uint32_t *src = malloc(sizeof(uint32_t) * (s->len ? s->len : 1));
  if (!src) abort();
  size_t n = 0;
  for (size_t i = 0; i < s->len;) {
    size_t adv;
    src[n++] = scr_case_decode(s->data + i, &adv);
    i += adv;
  }
  uint32_t *dst = NULL;
  int out = unicode_normalize(&dst, src, (int)n, nt, NULL, scr_norm_realloc);
  free(src);
  if (out < 0) abort();
  ScrJsonBuf b;
  scr_jb_init(&b);
  for (int j = 0; j < out; j++) scr_case_put_cp(&b, dst[j]);
  free(dst);
  return scr_jb_finish(&b);
}

/* ── assert.match / assert.doesNotMatch ──────────────────────────────────
 * Lives here (not scr_assert.c) because it needs the matcher, and every
 * call site carries a regex value — the regex link switch is already on,
 * so assert-only binaries never pull libregexp. A fresh exec from index 0:
 * Node's exec on a fresh regex literal; lastIndex statefulness is not
 * modeled anywhere in this runtime, so g/y-flagged regexes test like
 * their flag-free twins here instead of aborting (assert.match(s, /x/g)
 * works in Node — matching that beats scr_regex_test's fence;
 * SEMANTICS.md 107 covers reused stateful regexes). */
/* A fresh exec from index 0 (assert.match's stance: g/y-flagged regexes
 * test like their flag-free twins here — SEMANTICS.md 107 covers reused
 * stateful regexes). */
static bool scr_assert_regex_hits(ScrRegex *re, ScrStr *s) {
  uint8_t *bc = scr_regex_bc(re);
  int len;
  uint16_t *u = scr_to_utf16(s, &len);
  uint8_t **capture = scr_capture_alloc(bc);
  bool matched = scr_exec(capture, bc, u, 0, len) == 1;
  free(capture);
  free(u);
  return matched;
}

/* The regex's own inspection — /source/ + FLAGS IN GETTER ORDER
 * (dgimsuvy), not source order. +1. */
static ScrStr *scr_assert_regex_render(ScrRegex *re) {
  size_t cap = re->source->len + re->flags->len + 2;
  char *buf = malloc(cap);
  if (!buf) scr_trap("scriptc: out of memory\n");
  size_t n = 0;
  buf[n++] = '/';
  memcpy(buf + n, re->source->data, re->source->len);
  n += re->source->len;
  buf[n++] = '/';
  for (const char *f = "dgimsuvy"; *f; f++) {
    for (size_t i = 0; i < re->flags->len; i++) {
      if (re->flags->data[i] == *f) buf[n++] = *f;
    }
  }
  ScrStr *out = scr_str_new(buf, n);
  free(buf);
  return out;
}

/* Node's regex-mismatch AssertionError: 'The input did not match the
 * regular expression /re/flags. Input:\n\n<inspect(input)>\n' (the
 * was-expected-to-not-match head when negated). Always throws. */
static void scr_assert_regex_input_fail(bool negated, ScrRegex *re, ScrStr *input) {
  ScrStr *insp = scr_assert_inspect_str(input);
  ScrStr *rre = scr_assert_regex_render(re);
  const char *head = negated
      ? "The input was expected to not match the regular expression "
      : "The input did not match the regular expression ";
  const char *mid = ". Input:\n\n";
  size_t cap = strlen(head) + rre->len + strlen(mid) + insp->len + 1;
  char *buf = malloc(cap);
  if (!buf) scr_trap("scriptc: out of memory\n");
  size_t n = 0;
  memcpy(buf + n, head, strlen(head));
  n += strlen(head);
  memcpy(buf + n, rre->data, rre->len);
  n += rre->len;
  memcpy(buf + n, mid, strlen(mid));
  n += strlen(mid);
  memcpy(buf + n, insp->data, insp->len);
  n += insp->len;
  buf[n++] = '\n';
  scr_str_release(insp);
  scr_str_release(rre);
  ScrStr *message = scr_str_new(buf, n);
  free(buf);
  scr_assert_fail_msg(message);
}

void scr_assert_match(ScrStr *s, ScrRegex *re, bool negated, ScrStr *msg,
                      bool has_msg) {
  bool matched = scr_assert_regex_hits(re, s);
  if (negated ? !matched : matched) return;
  if (has_msg) {
    scr_assert_fail_msg(scr_str_retain(msg));
    return;
  }
  scr_assert_regex_input_fail(negated, re, s);
}

/* assert.throws(fn, /re/) whose thrown Error did not satisfy the regex:
 * Node tests String(actual) — Error.prototype.toString's "Name: message"
 * — and reports the mismatch with that string inspected. */
void scr_assert_throws_regex(ScrRegex *re, ScrError *err, ScrStr *msg, bool has_msg) {
  ScrStr *str = scr_error_to_string(err);
  bool matched = scr_assert_regex_hits(re, str);
  if (matched) {
    scr_str_release(str);
    return;
  }
  if (has_msg) {
    scr_str_release(str);
    scr_assert_fail_msg(scr_str_retain(msg));
    return;
  }
  scr_assert_regex_input_fail(false, re, str);
  scr_str_release(str);
}

/* assert.doesNotReject's regex predicate: does String(error) satisfy the
 * regex? Never throws — the caller inverts the verdict into either the
 * unwanted-rejection AssertionError or a rethrow of the original. */
bool scr_assert_regex_err_test(ScrRegex *re, ScrError *err) {
  ScrStr *str = scr_error_to_string(err);
  bool matched = scr_assert_regex_hits(re, str);
  scr_str_release(str);
  return matched;
}

/* The regex-valued shape slot (assert.throws(fn, {message: /re/})):
 * test the stashed actual key eagerly and store verdict + rendering, so
 * scr_assert.c's comparison and diff stay libregexp-free. An absent
 * actual key (NULL code) is a mismatch — Node's `key in actual` test. */
void scr_assert_shape_re(int key, ScrRegex *re) {
  ScrStr *actual = scr_assert_shape_actual(key);
  bool matched = actual != NULL && scr_assert_regex_hits(re, actual);
  scr_assert_shape_slot_re(key, matched, scr_assert_regex_render(re));
}

/* ── new RegExp(pattern, flags) — runtime construction ────────────────
 * A heap ScrRegex (rc 1) over the same engine the literals use. The
 * pattern compiles EAGERLY so an invalid pattern throws Node's catchable
 * SyntaxError at construction (Node: "Invalid regular expression:
 * /pat/: detail" — the detail text is libregexp's, approximate fidelity
 * by design; e.name is exact). A bad flag string throws Node's
 * "Invalid flags supplied to RegExp constructor '<flags>'". An empty
 * pattern stores the spec's "(?:)" source, like Node. Borrows both; +1.
 *
 * The flag string is validated WHOLE before the pattern is looked at,
 * because Node does: three separate things are the same SyntaxError, and
 * measuring them against node v25.9.0 rather than reading one of them out
 * of the old code is what found the second and third.
 *
 *   an unknown letter   new RegExp("a", "x")   -> SyntaxError
 *   a REPEATED letter   new RegExp("a", "gg")  -> SyntaxError
 *   'u' AND 'v'         new RegExp("a", "uv")  -> SyntaxError
 *
 * and the message quotes the flags in full — node prints all forty of a
 * forty-character string, where this used to print twenty.
 *
 * 'v' (unicodeSets) IS accepted: it is LRE_FLAG_UNICODE_SETS, which the
 * vendored libregexp implements and which three sites in this file
 * already read beside LRE_FLAG_UNICODE.
 *
 * 'd' (hasIndices) is deliberately NOT accepted, and this is the one
 * letter where the SyntaxError above is not Node's answer — node builds
 * the regex. There is no LRE flag for it and a match result here carries
 * no `indices`, so admitting the letter would answer the question wrongly
 * instead of refusing it. Taking 'd' means taking the whole `indices`
 * surface. */
ScrRegex *scr_regex_new(ScrStr *pattern, ScrStr *flags) {
  /* 'd' is LAST so the u/v bit positions below keep their indices. */
  static const char kFlagAlphabet[] = "gimsuvyd";
  static const char kFlagAlphabetOrder[] = "dgimsuvy"; /* the GETTER order */
  unsigned seen = 0;
  bool bad_flags = false;
  for (size_t i = 0; i < flags->len; i++) {
    const char c = flags->data[i];
    const char *at = c ? strchr(kFlagAlphabet, c) : NULL;
    if (!at) { bad_flags = true; break; }
    const unsigned bit = 1u << (unsigned)(at - kFlagAlphabet);
    if (seen & bit) { bad_flags = true; break; } /* a repeat is an error */
    seen |= bit;
  }
  /* /u and /v are two different pattern grammars, not two switches. */
  if ((seen & (1u << 4)) && (seen & (1u << 5))) bad_flags = true;
  if (bad_flags) {
    const size_t cap = flags->len + 64; /* the fixed text is 47 bytes */
    char *msg = malloc(cap);
    if (!msg) scr_trap("scriptc: out of memory\n");
    int n = snprintf(msg, cap,
                     "Invalid flags supplied to RegExp constructor '%.*s'",
                     (int)flags->len, flags->data);
    if (n < 0) n = 0;
    if ((size_t)n >= cap) n = (int)(cap - 1);
    scr_throw_error_msg(SCR_ERR_SYNTAX, msg, (size_t)n);
    free(msg);
    return NULL;
  }
  /* The flag string is OBSERVABLE — re.flags, String(re), inspect and the
   * invalid-pattern SyntaxError all quote it — and JS reports it in GETTER
   * order (dgimsuvy), never the order it was passed: node answers
   * new RegExp("a","yg").flags with "gy". Store it normalised ONCE here, so
   * every reader downstream is right without knowing about it. (Literals
   * are normalised in the frontend, at lowerRegexLiteral — the two
   * constructors are the only two places a flag string is born.) The
   * VALIDATION above deliberately ran on the string as passed, because the
   * error message quotes what the caller wrote. */
  char ordered[8];
  size_t olen = 0;
  for (const char *f = kFlagAlphabetOrder; *f; f++) {
    for (size_t i = 0; i < flags->len; i++) {
      if (flags->data[i] == *f) { ordered[olen++] = *f; break; }
    }
  }
  ScrRegex *re = calloc(1, sizeof *re);
  if (!re) {
    scr_trap("scriptc: out of memory\n");
  }
  re->rc = 1;
  re->source = pattern->len > 0 ? scr_str_retain(pattern) : scr_str_new("(?:)", 4);
  re->flags = scr_str_new(ordered, olen);
  /* Eager compile — the literal path stays lazy (its failure is an
   * abort; tsc already parsed those patterns). */
  int lre_flags = scr_lre_flags(re->flags);
  const char *pat = re->source->data;
  size_t pat_len = re->source->len;
  char *cesu = NULL;
  if (!(lre_flags & (LRE_FLAG_UNICODE | LRE_FLAG_UNICODE_SETS))) {
    cesu = scr_pattern_cesu8(re->source, &pat_len);
    if (cesu) pat = cesu;
  }
  char error_msg[64];
  int bc_len;
  uint8_t *bc = lre_compile(&bc_len, error_msg, sizeof error_msg, pat, pat_len,
                            lre_flags, lre_opaque());
  free(cesu);
  if (!bc) {
    char msg[192];
    int n = snprintf(msg, sizeof msg, "Invalid regular expression: /%.64s/%.8s: %s",
                     re->source->data, re->flags->data, scr_v8_regex_error(error_msg, re->source->data, re->source->len));
    scr_str_release(re->source);
    scr_str_release(re->flags);
    free(re);
    scr_throw_error_msg(SCR_ERR_SYNTAX, msg, (size_t)n);
    return NULL;
  }
  re->bc = bc;
  return re;
}

/* libregexp's parse-error text as V8 words it ("Invalid regular expression: /(/: Unterminated group"): the table covers every
 * error a pattern of the supported alphabet can raise that V8 also raises; one libregexp text that V8 splits in two is decided by the
 * pattern ("unexpected end" is an unterminated class, or a trailing backslash). An unlisted text passes through. */
static const char *scr_v8_regex_error(const char *lre, const char *pat, size_t patlen) {
  static const struct { const char *from, *to; } map[] = {
    {"expecting ')'", "Unterminated group"},
    {"extraneous characters at the end", "Unmatched ')'"},
    {"nothing to repeat", "Nothing to repeat"},
    {"invalid repetition count", "numbers out of order in {} quantifier"},
    {"duplicate group name", "Duplicate capture group name"},
    {"invalid group", "Invalid group"},
    {"invalid group name", "Invalid capture group name"},
    {"expecting group name", "Invalid capture group name"},
    {"group name not defined", "Invalid named capture referenced"},
    {"unknown unicode property name", "Invalid property name"},
    {"unknown unicode property value", "Invalid property name"},
    {"unknown unicode script", "Invalid property name"},
    {"unknown unicode general category", "Invalid property name"},
    {"too many captures", "Regular expression too large"},
  };
  for (size_t i = 0; i < sizeof map / sizeof map[0]; i++)
    if (strcmp(lre, map[i].from) == 0) return map[i].to;
  if (strcmp(lre, "invalid class range") == 0) {
    /* Only a unicode-mode pattern reaches this with a class escape beside the dash (`[\\d-a]`); a plain reversed range is out of order. */
    for (size_t i = 0; i + 2 < patlen; i++) {
      const char *cls = "dDwWsSpP";
      if (pat[i] == '\\' && memchr(cls, pat[i + 1], 8) && pat[i + 2] == '-') return "Invalid character class";
      if (pat[i] == '-' && pat[i + 1] == '\\' && i + 2 < patlen && memchr(cls, pat[i + 2], 8)) return "Invalid character class";
    }
    return "Range out of order in character class";
  }
  if (strcmp(lre, "unexpected end") == 0) {
    size_t bs = 0;
    while (bs < patlen && pat[patlen - 1 - bs] == '\\') bs++;
    return (bs & 1) ? "\\ at end of pattern" : "Unterminated character class";
  }
  if (strcmp(lre, "invalid escape sequence in regular expression") == 0) {
    for (size_t i = 0; i + 1 < patlen; i++) if (pat[i] == '\\' && pat[i + 1] == 'u') return "Invalid Unicode escape";
    return "Invalid escape";
  }
  return lre;
}

/* Decode the code point at p (well-formed UTF-8 by the string
 * invariant); *adv gets the byte length of the sequence. */
static uint32_t scr_re_utf8_decode(const char *p, size_t *adv) {
  unsigned char c = (unsigned char)p[0];
  if (c < 0x80) { *adv = 1; return c; }
  if (c < 0xE0) { *adv = 2; return ((uint32_t)(c & 0x1F) << 6) | ((unsigned char)p[1] & 0x3F); }
  if (c < 0xF0) {
    *adv = 3;
    return ((uint32_t)(c & 0x0F) << 12) | ((uint32_t)((unsigned char)p[1] & 0x3F) << 6) | ((unsigned char)p[2] & 0x3F);
  }
  *adv = 4;
  return ((uint32_t)(c & 0x07) << 18) | ((uint32_t)((unsigned char)p[1] & 0x3F) << 12) |
         ((uint32_t)((unsigned char)p[2] & 0x3F) << 6) | ((unsigned char)p[3] & 0x3F);
}

/* ── RegExp.escape ────────────────────────────────────────────────────
 * ECMA-262 (ES2025) RegExp.escape over the UTF-8 storage. Per-code-point
 * EncodeForRegExpEscape: a LEADING ASCII letter/digit hex-escapes (so a
 * concatenation can't extend a token), SyntaxCharacters and '/' take a
 * backslash, the "other punctuators" ∪ WhiteSpace ∪ LineTerminator set
 * hex-escapes (\xNN below U+0100, \uNNNN above — lowercase hex, per
 * spec), and everything else passes through. The spec's surrogate arm is
 * unreachable over well-formed storage (SEMANTICS.md 2). Borrows s;
 * result +1. */
static bool scr_regexp_syntax_char(uint32_t cp) {
  switch (cp) {
    case '^': case '$': case '\\': case '.': case '*': case '+': case '?':
    case '(': case ')': case '[': case ']': case '{': case '}': case '|':
    case '/':
      return true;
    default:
      return false;
  }
}

/* The ControlEscape arm: TAB/LF/VT/FF/CR escape as \t \n \v \f \r (the
 * spec maps them through ControlEscape before the hex arm). Returns the
 * escape letter, or 0 when cp isn't one of the five. */
static char scr_regexp_control_escape(uint32_t cp) {
  switch (cp) {
    case 0x09: return 't';
    case 0x0A: return 'n';
    case 0x0B: return 'v';
    case 0x0C: return 'f';
    case 0x0D: return 'r';
    default: return 0;
  }
}

static bool scr_regexp_hex_escaped(uint32_t cp) {
  switch (cp) {
    /* other punctuators */
    case ',': case '-': case '=': case '<': case '>': case '#': case '&':
    case '!': case '%': case ':': case ';': case '@': case '~': case '\'':
    case '`': case '"':
      return true;
    /* WhiteSpace ∪ LineTerminator less the ControlEscape five */
    case 0x20: case 0xA0: case 0x1680: case 0x2028: case 0x2029:
    case 0x202F: case 0x205F: case 0x3000: case 0xFEFF:
      return true;
    default:
      return cp >= 0x2000 && cp <= 0x200A;
  }
}

/* Encoded byte length of cp at position `first` (raw = its UTF-8 length). */
static size_t scr_regexp_escape_len(uint32_t cp, bool first, size_t raw) {
  if (first && ((cp >= '0' && cp <= '9') || (cp >= 'A' && cp <= 'Z') || (cp >= 'a' && cp <= 'z'))) return 4;
  if (scr_regexp_syntax_char(cp) || scr_regexp_control_escape(cp) != 0) return 2;
  if (scr_regexp_hex_escaped(cp)) return cp < 0x100 ? 4 : 6;
  return raw;
}

ScrStr *scr_regexp_escape(ScrStr *s) {
  static const char hex[] = "0123456789abcdef";
  size_t out_len = 0;
  bool first = true;
  for (size_t i = 0; i < s->len;) {
    size_t adv;
    uint32_t cp = scr_re_utf8_decode(s->data + i, &adv);
    out_len += scr_regexp_escape_len(cp, first, adv);
    first = false;
    i += adv;
  }
  if (out_len == s->len) return scr_str_retain(s); /* nothing escapes — share */
  ScrStr *out = scr_str_alloc_raw(out_len, out_len);
  char *w = out->data;
  first = true;
  for (size_t i = 0; i < s->len;) {
    size_t adv;
    uint32_t cp = scr_re_utf8_decode(s->data + i, &adv);
    size_t enc = scr_regexp_escape_len(cp, first, adv);
    if (enc == adv) { /* pass-through: an escape's length never matches raw */
      memcpy(w, s->data + i, adv);
      w += adv;
    } else if (enc == 2) {
      char ctl = scr_regexp_control_escape(cp);
      *w++ = '\\';
      *w++ = ctl != 0 ? ctl : (char)cp;
    } else if (enc == 4) {
      *w++ = '\\';
      *w++ = 'x';
      *w++ = hex[(cp >> 4) & 0xF];
      *w++ = hex[cp & 0xF];
    } else {
      *w++ = '\\';
      *w++ = 'u';
      *w++ = hex[(cp >> 12) & 0xF];
      *w++ = hex[(cp >> 8) & 0xF];
      *w++ = hex[(cp >> 4) & 0xF];
      *w++ = hex[cp & 0xF];
    }
    first = false;
    i += adv;
  }
  out->len = (uint32_t)out_len;
  out->data[out_len] = '\0';
  return out;
}

/* ── the checked-dynamic RegExp handle (SCR_DYNH_REGEX) ─────────────────
 * A regex crosses into the checked-dynamic tree BY REFERENCE, like the
 * socket/stream handles: the value is an immutable (pattern, flags) pair
 * — no lastIndex state is modeled here at all — so boxing is a retain and
 * identity survives the round trip with nothing to copy and nothing to
 * alias.
 *
 * The MODELED surface is the part with a complete static lowering:
 * `test`, `toString`, and the read-only literal properties (source,
 * flags, and the flag booleans, which are derived from the flags text
 * exactly as the static reads derive them). Everything else — `exec`
 * (Node's result is an array carrying `index`/`input`/`groups`, which the
 * dyn tree's plain arrays cannot carry), `compile`, and `lastIndex` in
 * either direction — throws the loud not-supported ladder rather than
 * answering approximately. A regex reached through a dyn value must not
 * be able to say something a regex reached statically would not.
 *
 * `test` on a /g or /y regex is the one place this matters for safety:
 * the static entry point ABORTS the process there (stateful lastIndex is
 * out of the slice), and an abort behind a dynamic member call is a
 * process death with no stack the program could have caught. The flags
 * are checked here first so the dynamic spelling throws the same
 * catchable refusal the frontend gives the static one. */

static bool scr_regex_dynh_has_flag(const ScrRegex *re, char f) {
  for (size_t i = 0; i < re->flags->len; i++) {
    if (re->flags->data[i] == f) return true;
  }
  return false;
}

static void scr_regex_dynh_unsupported(const char *member, const char *why) {
  char msg[240];
  const int n = snprintf(msg, sizeof msg,
                         "'RegExp.prototype.%s' on a dynamic value is not supported yet%s%s",
                         member, why ? " — " : "", why ? why : "");
  scr_throw_error_msg(SCR_ERR_ERROR, msg, (size_t)n);
}

/* `/source/flags` — the spec's RegExp.prototype.toString, which is the
 * source text verbatim (already the spec's escaped form: scr_regex_new
 * stores "(?:)" for an empty pattern) between slashes. */
static ScrDyn *scr_regex_dynh_to_string(const ScrRegex *re) {
  const size_t len = re->source->len + re->flags->len + 2;
  ScrStr *out = scr_str_alloc_raw(len, len);
  char *w = out->data;
  *w++ = '/';
  memcpy(w, re->source->data, re->source->len);
  w += re->source->len;
  *w++ = '/';
  memcpy(w, re->flags->data, re->flags->len);
  out->len = (uint32_t)len;
  out->data[len] = '\0';
  ScrDyn *d = scr_dyn_new_str(out);
  scr_str_release(out);
  return d;
}

/* ── RegExp.prototype.exec on a dynamic receiver ───────────────────────
 *
 * The static `exec` answers the honest `string[]` slice (nonparticipating
 * captures read "", and `.index` / `.input` / `.groups` are fenced per
 * member); a dynamic receiver has no static type to fence against, so its
 * answer is the REAL result: an array whose elements are the match and its
 * captures (a capture that did not participate is `undefined`) and whose
 * own enumerable properties are `index`, `input`, `groups` and — under /d —
 * `indices`, in that order (RegExpBuiltinExec steps 33-38, ES2025). The
 * array carries them in its named-property table (scr_dyn_arr_extra_set),
 * which is what a dyn array could not do before.
 *
 * The match itself is scr_regex_run — the SAME routine test and the static
 * exec use, so lastIndex (read as ToLength for /g and /y, advanced on a
 * hit, reset on a miss) cannot differ between the spellings. */

/* A UTF-16 slice [start, end) of the subject as a dyn string. */
static ScrDyn *scr_regex_dyn_slice(const uint16_t *u, int start, int end) {
  ScrStr *s = scr_str_from_utf16(u, start, end);
  ScrDyn *d = scr_dyn_new_str(s);
  scr_str_release(s);
  return d;
}

static ScrDyn *scr_regex_dyn_pair(int start, int end) {
  ScrDyn *p = scr_dyn_new_arr();
  scr_dyn_arr_push(p, scr_dyn_new_num((double)start));
  scr_dyn_arr_push(p, scr_dyn_new_num((double)end));
  return p;
}

/* The `groups` object: null-prototype, one property per NAMED capture in
 * group order, undefined for a group that did not participate. A name that
 * appears in several alternatives (ES2025 duplicate named groups) holds the
 * participating one. `as_indices` fills it with [start, end] pairs instead
 * of substrings. Answers undefined when the pattern has no named group. */
static ScrDyn *scr_regex_dyn_groups(const uint8_t *bc, const uint16_t *u, uint8_t **capture,
                                    int capture_count, bool as_indices) {
  if (!(lre_get_flags(bc) & LRE_FLAG_NAMED_GROUPS)) return scr_dyn_retain(scr_dyn_undefined());
  const uint8_t *ubase = (const uint8_t *)u;
  ScrDyn *g = scr_dyn_new_obj();
  g->null_proto = true;
  const char *p = lre_get_groupnames(bc);
  for (int k = 1; k < capture_count; k++) {
    const size_t glen = strlen(p);
    if (glen > 0) {
      const uint8_t *cs = capture[2 * k], *ce = capture[2 * k + 1];
      const bool part = cs != NULL && ce != NULL;
      ScrDyn *existing = scr_dyn_obj_get(g, p, glen); /* borrowed */
      if (existing == NULL || (existing->kind == SCR_DYN_UNDEF && part)) {
        const int s0 = part ? (int)((cs - ubase) >> 1) : 0;
        const int e0 = part ? (int)((ce - ubase) >> 1) : 0;
        ScrDyn *v = !part ? scr_dyn_retain(scr_dyn_undefined())
                          : as_indices ? scr_regex_dyn_pair(s0, e0) : scr_regex_dyn_slice(u, s0, e0);
        scr_dyn_obj_set(g, p, glen, v); /* ownership moves; overwrites in place */
      }
    }
    p += glen + LRE_GROUP_NAME_TRAILER_LEN;
  }
  return g;
}

/* The exec-shaped result of one match: [whole, ...captures] with undefined for a group that did not participate, plus index, input,
 * groups (and indices under /d). `capture` is scr_exec's output over `u`; `s` is the subject. +1. */
static ScrDyn *scr_regex_dyn_result(ScrRegex *re, const uint8_t *bc, const uint16_t *u, ScrStr *s, uint8_t **capture) {
  const uint8_t *ubase = (const uint8_t *)u;
  const int count = lre_get_capture_count(bc);
  ScrDyn *out = scr_dyn_new_arr();
  for (int k = 0; k < count; k++) {
    const uint8_t *cs = capture[2 * k], *ce = capture[2 * k + 1];
    if (cs == NULL || ce == NULL) {
      scr_dyn_arr_push(out, scr_dyn_retain(scr_dyn_undefined()));
    } else {
      scr_dyn_arr_push(out, scr_regex_dyn_slice(u, (int)((cs - ubase) >> 1), (int)((ce - ubase) >> 1)));
    }
  }
  scr_dyn_arr_extra_set(out, "index", 5, scr_dyn_new_num((double)((capture[0] - ubase) >> 1)));
  ScrDyn *input = scr_dyn_new_str(s);
  scr_dyn_arr_extra_set(out, "input", 5, input);
  scr_dyn_arr_extra_set(out, "groups", 6, scr_regex_dyn_groups(bc, u, capture, count, false));
  if (scr_regex_dynh_has_flag(re, 'd')) {
    ScrDyn *ind = scr_dyn_new_arr();
    for (int k = 0; k < count; k++) {
      const uint8_t *cs = capture[2 * k], *ce = capture[2 * k + 1];
      if (cs == NULL || ce == NULL) {
        scr_dyn_arr_push(ind, scr_dyn_retain(scr_dyn_undefined()));
      } else {
        scr_dyn_arr_push(ind, scr_regex_dyn_pair((int)((cs - ubase) >> 1), (int)((ce - ubase) >> 1)));
      }
    }
    scr_dyn_arr_extra_set(ind, "groups", 6, scr_regex_dyn_groups(bc, u, capture, count, true));
    scr_dyn_arr_extra_set(out, "indices", 7, ind);
  }
  return out;
}

static ScrDyn *scr_regex_dynh_exec(ScrRegex *re, ScrDyn *const *args, size_t argc) {
  /* ToString(argument): a missing argument is the string "undefined". */
  ScrStr *s = scr_dyn_string_coerce_js(argc > 0 ? args[0] : scr_dyn_undefined());
  if (s == NULL) return NULL; /* ToString threw: pending */
  uint8_t *bc = scr_regex_bc(re);
  int len;
  uint16_t *u = scr_to_utf16(s, &len);
  uint8_t **capture = scr_capture_alloc(bc);
  const int rc = scr_regex_run(re, bc, u, len, capture);
  ScrDyn *out = rc != 1 ? scr_dyn_new_null() : scr_regex_dyn_result(re, bc, u, s, capture);
  free(capture);
  free(u);
  scr_str_release(s);
  return out;
}

/* s.matchAll(re) on a dyn receiver: the exec-shaped result of every match, drained eagerly into a dyn array (the lane's
 * iterator convention, like map.entries()). A non-global regex throws Node's TypeError. The spec clones the regex with its
 * lastIndex, so the drain starts there. */
static ScrDyn *scr_regex_dynh_match_all(ScrStr *s, ScrRegex *re) {
  uint8_t *bc = scr_regex_bc(re);
  const int re_flags = lre_get_flags(bc);
  if (!(re_flags & LRE_FLAG_GLOBAL)) {
    static const char msg[] = "String.prototype.matchAll called with a non-global RegExp argument";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    return NULL;
  }
  const bool unicode = (re_flags & (LRE_FLAG_UNICODE | LRE_FLAG_UNICODE_SETS)) != 0;
  int len;
  uint16_t *u = scr_to_utf16(s, &len);
  uint8_t **capture = scr_capture_alloc(bc);
  const uint8_t *ubase = (const uint8_t *)u;
  ScrDyn *out = scr_dyn_new_arr();
  const double li = scr_regex_to_length(re->last_index);
  int pos = li > (double)len ? len + 1 : (int)li;
  while (pos <= len) {
    if (scr_exec(capture, bc, u, pos, len) != 1) break;
    const int start = (int)((capture[0] - ubase) >> 1), end = (int)((capture[1] - ubase) >> 1);
    scr_dyn_arr_push(out, scr_regex_dyn_result(re, bc, u, s, capture));
    pos = end == start ? scr_advance(u, len, end, unicode) : end;
  }
  free(capture);
  free(u);
  return out;
}

/* UTF-16 units in the UTF-8 bytes [p, p + n). */
static size_t scr_regex_utf16_units(const char *p, size_t n) {
  size_t units = 0;
  for (size_t i = 0; i < n; i++) {
    const unsigned char c = (unsigned char)p[i];
    if ((c & 0xC0) == 0x80) continue;
    units += c >= 0xF0 ? 2 : 1;
  }
  return units;
}

/* s.replace / s.replaceAll(pattern, replacer function) on a dyn receiver. Every match is found before the first call (the spec
 * collects the results, then calls the replacer), and each call gets (match, ...captures, position, string[, groups]). +1, or NULL
 * with an exception pending. */
static ScrStr *scr_regex_dynh_replace_fn(ScrStr *s, const ScrDyn *pat, const ScrDyn *fn, bool all) {
  ScrRegex *re = pat != NULL && pat->kind == SCR_DYN_HANDLE && pat->v.handle.tag == SCR_DYNH_REGEX ? (ScrRegex *)pat->v.handle.ptr : NULL;
  ScrJsonBuf out;
  scr_jb_init(&out);
  ScrDyn *sd = scr_dyn_new_str(s);
  if (re == NULL) {
    ScrStr *ps = scr_dyn_string_coerce_js(pat != NULL ? pat : scr_dyn_undefined());
    if (ps == NULL) { scr_dyn_release(sd); return NULL; }
    size_t from = 0, i = 0;
    const size_t plen = ps->len;
    for (;;) {
      size_t at;
      if (plen == 0) {
        at = i;
      } else {
        const char *hit = i + plen <= s->len ? (const char *)memchr(s->data + i, ps->data[0], s->len - i - plen + 1) : NULL;
        if (!hit) break;
        at = (size_t)(hit - s->data);
        if (memcmp(s->data + at, ps->data, plen) != 0) { i = at + 1; continue; }
      }
      scr_jb_put_part(&out, s, from, at);
      ScrDyn *args[3] = { scr_dyn_new_str(ps), scr_dyn_new_num((double)scr_regex_utf16_units(s->data, at)), sd };
      ScrDyn *r = scr_dyn_call(fn, args, 3, "replace");
      scr_dyn_release(args[0]);
      scr_dyn_release(args[1]);
      ScrStr *rs = r != NULL ? scr_dyn_string_coerce_js(r) : NULL;
      if (r != NULL) scr_dyn_release(r);
      if (rs == NULL) { scr_str_release(ps); scr_dyn_release(sd); return NULL; }
      scr_jb_put_part(&out, rs, 0, rs->len);
      scr_str_release(rs);
      from = at + plen;
      if (!all) break;
      if (plen == 0) {
        if (at >= s->len) break;
        size_t step = 1;
        const unsigned char c = (unsigned char)s->data[at];
        if (c >= 0xF0) step = 4; else if (c >= 0xE0) step = 3; else if (c >= 0xC0) step = 2;
        if (at + step > s->len) step = s->len - at;
        i = at + step;
        scr_jb_put_part(&out, s, at, at + step);
        from = i;
      } else {
        i = from;
      }
    }
    scr_jb_put_part(&out, s, from, s->len);
    scr_str_release(ps);
    scr_dyn_release(sd);
    return scr_jb_finish_halves(&out);
  }
  uint8_t *bc = scr_regex_bc(re);
  const int re_flags = lre_get_flags(bc);
  const bool global = (re_flags & LRE_FLAG_GLOBAL) != 0, sticky = (re_flags & LRE_FLAG_STICKY) != 0;
  if (all && !global) {
    static const char msg[] = "String.prototype.replaceAll called with a non-global RegExp argument";
    scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
    scr_dyn_release(sd);
    return NULL;
  }
  const bool unicode = (re_flags & (LRE_FLAG_UNICODE | LRE_FLAG_UNICODE_SETS)) != 0;
  const int count = lre_get_capture_count(bc);
  int len;
  uint16_t *u = scr_to_utf16(s, &len);
  const uint8_t *ubase = (const uint8_t *)u;
  /* the matches, each as its capture pointers (they point into u) */
  size_t nm = 0, mcap = 4;
  uint8_t **caps = malloc(sizeof(uint8_t *) * 2 * (size_t)count * mcap);
  if (!caps) abort();
  uint8_t **capture = scr_capture_alloc(bc);
  double li = scr_regex_to_length(re->last_index);
  if (global || !sticky) li = 0;
  int pos = li > (double)len ? len + 1 : (int)li;
  if (!global && sticky && li > (double)len) re->last_index = 0;
  while (pos <= len) {
    if (scr_exec(capture, bc, u, pos, len) != 1) { if (!global && sticky) re->last_index = 0; break; }
    const int start = (int)((capture[0] - ubase) >> 1), end = (int)((capture[1] - ubase) >> 1);
    if (nm == mcap) {
      mcap *= 2;
      caps = realloc(caps, sizeof(uint8_t *) * 2 * (size_t)count * mcap);
      if (!caps) abort();
    }
    memcpy(caps + nm * 2 * (size_t)count, capture, sizeof(uint8_t *) * 2 * (size_t)count);
    nm++;
    if (!global) { if (sticky) re->last_index = (double)end; break; }
    pos = end == start ? scr_advance(u, len, end, unicode) : end;
  }
  if (global) re->last_index = 0;
  free(capture);
  int from16 = 0;
  bool ok = true;
  for (size_t m = 0; m < nm && ok; m++) {
    uint8_t **c = caps + m * 2 * (size_t)count;
    const int start = (int)((c[0] - ubase) >> 1), end = (int)((c[1] - ubase) >> 1);
    if (start >= from16) scr_jb_put_utf16(&out, u, from16, start);
    ScrDyn *argv[64];
    ScrDyn **args = (size_t)count + 3 <= 64 ? argv : malloc(sizeof(ScrDyn *) * ((size_t)count + 3));
    size_t na = 0;
    for (int k = 0; k < count; k++) {
      const uint8_t *cs = c[2 * k], *ce = c[2 * k + 1];
      args[na++] = cs == NULL || ce == NULL ? scr_dyn_retain(scr_dyn_undefined())
                                            : scr_regex_dyn_slice(u, (int)((cs - ubase) >> 1), (int)((ce - ubase) >> 1));
    }
    args[na++] = scr_dyn_new_num((double)start);
    args[na++] = scr_dyn_retain(sd);
    ScrDyn *groups = scr_regex_dyn_groups(bc, u, c, count, false);
    if (groups->kind != SCR_DYN_UNDEF) args[na++] = groups; else scr_dyn_release(groups);
    ScrDyn *r = scr_dyn_call(fn, args, na, "replace");
    for (size_t k = 0; k < na; k++) scr_dyn_release(args[k]);
    if (args != argv) free(args);
    ScrStr *rs = r != NULL ? scr_dyn_string_coerce_js(r) : NULL;
    if (r != NULL) scr_dyn_release(r);
    if (rs == NULL) { ok = false; break; }
    scr_jb_put_part(&out, rs, 0, rs->len);
    scr_str_release(rs);
    from16 = end;
  }
  if (ok) scr_jb_put_utf16(&out, u, from16 < len ? from16 : len, len);
  free(caps);
  free(u);
  scr_dyn_release(sd);
  ScrStr *res = scr_jb_finish_halves(&out);
  if (!ok) { scr_str_release(res); return NULL; }
  return res;
}

/* A static match row as Node's exec-shaped result (dyn, +1): the row's strings (the absent string is undefined) plus index,
 * input and groups from the side table. NULL when `m` is not a row a regex built. Used by the printer, which then prints
 * the dyn tree exactly as it prints a dyn exec result. */
ScrDyn *scr_regex_row_dyn_new(ScrArr *m) {
  if (m == NULL || scr_idx_cap == 0) return scr_dyn_retain(scr_dyn_undefined());
  size_t h = scr_idx_hash(m) & (scr_idx_cap - 1);
  while (scr_idx_tab[h].key != NULL && scr_idx_tab[h].key != m) h = (h + 1) & (scr_idx_cap - 1);
  if (scr_idx_tab[h].key == NULL) return scr_dyn_retain(scr_dyn_undefined());
  const ScrIdxEnt *e = &scr_idx_tab[h];
  const size_t n = (size_t)scr_arr_len(m);
  ScrDyn *out = scr_dyn_new_arr();
  for (size_t k = 0; k < n; k++) {
    ScrStr *v = scr_arr_get_ref(m, (double)k); /* +1 */
    scr_dyn_arr_push(out, scr_str_is_absent(v) ? scr_dyn_retain(scr_dyn_undefined()) : scr_dyn_new_str(v));
    scr_str_release(v);
  }
  scr_dyn_arr_extra_set(out, "index", 5, scr_dyn_new_num(e->idx));
  scr_dyn_arr_extra_set(out, "input", 5, scr_dyn_new_str(e->input));
  ScrDyn *groups;
  if (e->names == NULL) {
    groups = scr_dyn_retain(scr_dyn_undefined());
  } else {
    groups = scr_dyn_new_obj();
    groups->null_proto = true;
    const char *p = e->names;
    for (size_t k = 1; k < n; k++) {
      const size_t glen = strlen(p);
      if (glen > 0) {
        ScrStr *v = scr_arr_get_ref(m, (double)k); /* +1 */
        const bool part = !scr_str_is_absent(v);
        ScrDyn *existing = scr_dyn_obj_get(groups, p, glen);
        if (existing == NULL || (existing->kind == SCR_DYN_UNDEF && part)) {
          scr_dyn_obj_set(groups, p, glen, part ? scr_dyn_new_str(v) : scr_dyn_retain(scr_dyn_undefined()));
        }
        scr_str_release(v);
      }
      p += glen + LRE_GROUP_NAME_TRAILER_LEN;
    }
  }
  scr_dyn_arr_extra_set(out, "groups", 6, groups);
  return out;
}

/* The row's captured subject (`m.input`), +1; "" for an array no regex built (a cast that lied about its type). */
ScrStr *scr_regex_row_input_new(ScrArr *m) {
  if (m != NULL && scr_idx_cap != 0) {
    size_t h = scr_idx_hash(m) & (scr_idx_cap - 1);
    while (scr_idx_tab[h].key != NULL) {
      if (scr_idx_tab[h].key == m) return scr_str_retain(scr_idx_tab[h].input);
      h = (h + 1) & (scr_idx_cap - 1);
    }
  }
  return scr_str_new("", 0);
}

/* exec is reachable ONLY through the dyn dispatch unit (scr_dyn_invoke.c's
 * handle arm), so its body — the array and object machinery the result is
 * built from — is pulled in by an install the emitted main() performs only
 * for a program that links both the regex unit and the dispatch unit. Naming
 * scr_regex_dynh_exec straight from the ops' invoke would pin all of it into
 * every regex program (measured +12.6 KB .text in a plain static one). */
/* Deliberately NOT static: a file-local pointer with one constant store lets the
 * optimizer turn it into a flag and a direct call, which links exec back in. */
ScrDyn *(*scr_regex_exec_dyn_fn)(ScrRegex *re, ScrDyn *const *args, size_t argc) = NULL;
/* The dyn String methods built on the same machinery (match, matchAll, a function replacer) install with it. */
ScrDyn *(*scr_regex_matchall_dyn_fn)(ScrStr *s, ScrRegex *re) = NULL;
ScrStr *(*scr_regex_replace_fn_dyn_fn)(ScrStr *s, const ScrDyn *pat, const ScrDyn *fn, bool all) = NULL;
void scr_regex_dyn_exec_install(void) {
  scr_regex_exec_dyn_fn = &scr_regex_dynh_exec;
  scr_regex_matchall_dyn_fn = &scr_regex_dynh_match_all;
  scr_regex_replace_fn_dyn_fn = &scr_regex_dynh_replace_fn;
}

static ScrDyn *scr_regex_dynh_invoke(void *h, ScrDyn *self, const char *method,
                                     ScrDyn *const *args, size_t argc, const char *what) {
  ScrRegex *re = (ScrRegex *)h;
  (void)self;
  if (strcmp(method, "test") == 0) {
    const ScrDyn *a = argc > 0 ? args[0] : scr_dyn_undefined();
    ScrStr *s = scr_dyn_string_coerce_js(a); /* JS ToString, throws propagate */
    if (!s) return NULL;
    const bool r = scr_regex_test(re, s);
    scr_str_release(s);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_new_bool(r);
  }
  if (strcmp(method, "toString") == 0) return scr_regex_dynh_to_string(re);
  if (strcmp(method, "exec") == 0) {
    if (scr_regex_exec_dyn_fn == NULL) {
      /* Unreachable when the link gate held: only the dispatch unit calls
       * this, and a program that links it installs exec. A real answer
       * rather than an assert, so a gate that ever misses fails loudly. */
      static const char msg[] =
          "internal error: RegExp.prototype.exec on a dynamic receiver reached a binary without the dispatch unit";
      scr_throw_error_msg(SCR_ERR_ERROR, msg, sizeof msg - 1);
      return NULL;
    }
    return scr_regex_exec_dyn_fn(re, args, argc);
  }
  if (strcmp(method, "compile") == 0) {
    /* RegExp.prototype.compile re-initializes the regex IN PLACE. A regex
     * literal without g/y is one interned immortal static shared by every
     * evaluation of that literal (and of any equal one), so mutating the
     * receiver would change every other holder — a wrong answer where this
     * refuses. The one member of the class left loud, and for a
     * representation reason, not a missing algorithm. */
    scr_regex_dynh_unsupported(method, "a regex literal is one shared immutable value here, so re-initializing it in place would change every other evaluation of the same literal");
    return NULL;
  }
  {
    char msg[160];
    const int n = snprintf(msg, sizeof msg, "%s is not a function", what);
    scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
  }
  return NULL;
}

static ScrDyn *scr_regex_dynh_get(void *h, const char *key, size_t key_len) {
  ScrRegex *re = (ScrRegex *)h;
  (void)key_len;
  if (strcmp(key, "source") == 0) {
    ScrStr *s = scr_regex_source(re); /* +1 */
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  if (strcmp(key, "flags") == 0) {
    ScrStr *s = scr_regex_flags(re); /* +1 */
    ScrDyn *d = scr_dyn_new_str(s);
    scr_str_release(s);
    return d;
  }
  /* The flag booleans are derived from the flags text, exactly as the
   * static property reads derive them. */
  if (strcmp(key, "global") == 0) return scr_dyn_new_bool(scr_regex_dynh_has_flag(re, 'g'));
  if (strcmp(key, "ignoreCase") == 0) return scr_dyn_new_bool(scr_regex_dynh_has_flag(re, 'i'));
  if (strcmp(key, "multiline") == 0) return scr_dyn_new_bool(scr_regex_dynh_has_flag(re, 'm'));
  if (strcmp(key, "dotAll") == 0) return scr_dyn_new_bool(scr_regex_dynh_has_flag(re, 's'));
  if (strcmp(key, "unicode") == 0) return scr_dyn_new_bool(scr_regex_dynh_has_flag(re, 'u'));
  if (strcmp(key, "sticky") == 0) return scr_dyn_new_bool(scr_regex_dynh_has_flag(re, 'y'));
  if (strcmp(key, "hasIndices") == 0) return scr_dyn_new_bool(scr_regex_dynh_has_flag(re, 'd'));
  if (strcmp(key, "unicodeSets") == 0) return scr_dyn_new_bool(scr_regex_dynh_has_flag(re, 'v'));
  if (strcmp(key, "lastIndex") == 0) return scr_dyn_new_num(scr_regex_get_last_index(re));
  return NULL; /* not a modeled property — the caller answers undefined */
}

static bool scr_regex_dynh_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  (void)key_len;
  if (strcmp(key, "lastIndex") == 0) {
    if (value->kind != SCR_DYN_NUM) {
      scr_regex_dynh_unsupported("lastIndex", "only a number can be stored (ToNumber of other kinds is not modeled)");
      return true; /* handled, with the exception pending */
    }
    scr_regex_set_last_index((ScrRegex *)h, value->v.num);
    return true;
  }
  return false; /* the caller throws the loud ladder */
}

static const ScrDynHandleOps scr_regex_dynh_ops = {
  .cls = "RegExp",
  .retain = &scr_regex_retain_v,
  .release = &scr_regex_release_v,
  .invoke = &scr_regex_dynh_invoke,
  .get = &scr_regex_dynh_get,
  .set = &scr_regex_dynh_set,
  .pipe_from = NULL, /* no pipe destination */
};

void scr_regex_dyn_install(void) {
  scr_dyn_handle_install(SCR_DYNH_REGEX, &scr_regex_dynh_ops);
}

/* scr_collate.c installs the CLDR root collation here; scr_collate.c's constructor names it, so it is defined whether or not the dyn String hook below is compiled in. */
double (*scr_str_collate_hook)(const ScrStr *a, const ScrStr *b) = NULL;

#ifdef SCR_DYN_STREXT /* only a program that links scr_dyn_invoke.c has a caller of the hook (cc.ts derives the define from the source list) */
/* ── dyn String methods that need this unit (split / replace / replaceAll / search / normalize / codePointAt / isWellFormed /
 * toWellFormed / toLocaleLowerCase / toLocaleUpperCase) ──────────────────────────────────────────────────────────────────────
 * scr_dyn_invoke's String arm calls this hook (installed below, so a program that does not link this unit keeps the loud
 * "not supported yet" answer instead of a link error). `*handled` is cleared for the argument shapes this does not run
 * (a function replacer, a string pattern to search, locale arguments): the caller then fences exactly as before. */
/* The string-pattern replace of scr_copying.c (that unit is gated apart from this one), kept private here. */
static void dyn_strext_repl_put(char **buf, size_t *len, size_t *cap, const char *p, size_t n) {
  if (*len + n + 1 > *cap) {
    size_t nc = *cap ? *cap : 64;
    while (nc < *len + n + 1) nc *= 2;
    char *nb = (char *)realloc(*buf, nc);
    if (!nb) scr_trap("scriptc: out of memory\n");
    *buf = nb;
    *cap = nc;
  }
  if (n) memcpy(*buf + *len, p, n);
  *len += n;
}

static void dyn_strext_repl_substitute(char **buf, size_t *len, size_t *cap, const ScrStr *s, size_t pos,
                                size_t mlen, const ScrStr *rep) {
  const char *r = rep->data;
  size_t rl = rep->len;
  for (size_t i = 0; i < rl; i++) {
    if (r[i] == '$' && i + 1 < rl) {
      char c = r[i + 1];
      if (c == '$') { dyn_strext_repl_put(buf, len, cap, "$", 1); i++; continue; }
      if (c == '&') { dyn_strext_repl_put(buf, len, cap, s->data + pos, mlen); i++; continue; }
      if (c == '`') { dyn_strext_repl_put(buf, len, cap, s->data, pos); i++; continue; }
      if (c == '\'') { dyn_strext_repl_put(buf, len, cap, s->data + pos + mlen, s->len - pos - mlen); i++; continue; }
    }
    dyn_strext_repl_put(buf, len, cap, r + i, 1);
  }
}

static ScrStr *dyn_strext_replace_str(ScrStr *s, ScrStr *pat, ScrStr *rep, bool all) {
  char *buf = NULL;
  size_t len = 0, cap = 0;
  size_t from = 0; /* bytes of s already copied */
  size_t plen = pat->len;
  if (plen == 0) {
    size_t i = 0;
    for (;;) {
      dyn_strext_repl_put(&buf, &len, &cap, s->data + from, i - from);
      from = i;
      dyn_strext_repl_substitute(&buf, &len, &cap, s, i, 0, rep);
      if (!all || i >= s->len) break;
      /* copy one whole code point, then the next boundary */
      size_t step = 1;
      unsigned char c = (unsigned char)s->data[i];
      if (c >= 0xF0) step = 4; else if (c >= 0xE0) step = 3; else if (c >= 0xC0) step = 2;
      if (i + step > s->len) step = s->len - i;
      i += step;
    }
    dyn_strext_repl_put(&buf, &len, &cap, s->data + from, s->len - from);
  } else {
    size_t i = 0;
    while (i + plen <= s->len) {
      const char *hit = (const char *)memchr(s->data + i, pat->data[0], s->len - i - plen + 1);
      if (!hit) break;
      size_t at = (size_t)(hit - s->data);
      if (memcmp(s->data + at, pat->data, plen) != 0) { i = at + 1; continue; }
      dyn_strext_repl_put(&buf, &len, &cap, s->data + from, at - from);
      dyn_strext_repl_substitute(&buf, &len, &cap, s, at, plen, rep);
      from = at + plen;
      i = from;
      if (!all) break;
    }
    dyn_strext_repl_put(&buf, &len, &cap, s->data + from, s->len - from);
  }
  ScrStr *out = scr_str_new(buf ? buf : "", len);
  free(buf);
  return out;
}

static ScrDyn *dyn_strext_arr(ScrArr *a) {
  ScrDyn *d = scr_dyn_new_arr();
  for (size_t i = 0; i < a->len; i++) {
    ScrStr *e = (ScrStr *)(uintptr_t)a->data[i];
    ScrDyn *item = scr_dyn_new_str(e);
    scr_dyn_arr_push(d, item);
  }
  scr_arr_release(a);
  return d;
}

static ScrRegex *dyn_strext_regex(const ScrDyn *d) {
  return d != NULL && d->kind == SCR_DYN_HANDLE && d->v.handle.tag == SCR_DYNH_REGEX ? (ScrRegex *)d->v.handle.ptr : NULL;
}

static ScrDyn *dyn_strext_str(ScrStr *r) {
  if (r == NULL) return NULL;
  ScrDyn *d = scr_dyn_new_str(r);
  scr_str_release(r);
  return d;
}

static bool dyn_strext_is(const char *m, const char *n) { return strcmp(m, n) == 0; }


extern ScrDyn *(*scr_regex_matchall_dyn_fn)(ScrStr *s, ScrRegex *re);
extern ScrStr *(*scr_regex_replace_fn_dyn_fn)(ScrStr *s, const ScrDyn *pat, const ScrDyn *fn, bool all);
static ScrDyn *scr_dyn_str_ext_method(ScrDyn *recv, const char *m, ScrDyn *const *args, size_t argc, bool *handled) {
  *handled = true;
  ScrStr *s = (ScrStr *)recv->v.str;
  const ScrDyn *a0 = argc > 0 ? args[0] : NULL;
  const ScrDyn *a1 = argc > 1 ? args[1] : NULL;
  const bool u0 = a0 == NULL || a0->kind == SCR_DYN_UNDEF;
  if (dyn_strext_is(m, "localeCompare")) {
    /* the locales / options arguments select tailorings and options that the one-argument root comparison does not run */
    const ScrDyn *a2 = argc > 2 ? args[2] : NULL;
    if (scr_str_collate_hook == NULL || (a1 != NULL && a1->kind != SCR_DYN_UNDEF) || (a2 != NULL && a2->kind != SCR_DYN_UNDEF)) { *handled = false; return NULL; }
    ScrStr *t = scr_dyn_string_coerce(a0 != NULL ? a0 : scr_dyn_undefined());
    if (t == NULL) return NULL;
    double r = scr_str_collate_hook(s, t);
    scr_str_release(t);
    return scr_dyn_new_num(r);
  }
  if (dyn_strext_is(m, "isWellFormed")) return scr_dyn_new_bool(scr_str_is_well_formed(s));
  if (dyn_strext_is(m, "toWellFormed")) return dyn_strext_str(scr_str_to_well_formed(s));
  if (dyn_strext_is(m, "toLocaleLowerCase") || dyn_strext_is(m, "toLocaleUpperCase")) {
    if (!u0) {
      /* locales: a tag string, or a list whose first element is the tag (an empty list, a number, a boolean or a plain object is
       * the default locale; null is Node's TypeError) */
      const ScrDyn *tg = NULL;
      if (a0->kind == SCR_DYN_STR) tg = a0;
      else if (a0->kind == SCR_DYN_NULL) {
        static const char msg[] = "Cannot convert undefined or null to object";
        scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
        return NULL;
      } else if (a0->kind == SCR_DYN_ARR && a0->v.arr.len > 0) tg = a0->v.arr.items[0];
      if (tg != NULL) {
        ScrStr *tag;
        if (tg->kind == SCR_DYN_STR) {
          tag = scr_str_retain(tg->v.str);
        } else if (tg->kind == SCR_DYN_UNDEF || tg->kind == SCR_DYN_NULL || tg->kind == SCR_DYN_NUM || tg->kind == SCR_DYN_BOOL) {
          static const char msg[] = "Language ID should be string or object.";
          scr_throw_error_msg(SCR_ERR_TYPE, msg, sizeof msg - 1);
          return NULL;
        } else if (tg->kind == SCR_DYN_OBJ) { /* ToString is "[object Object]", which is no tag */
          static const char msg[] = "Incorrect locale information provided";
          scr_throw_error_msg(SCR_ERR_RANGE, msg, sizeof msg - 1);
          return NULL;
        } else {
          tag = scr_dyn_string_coerce_js(tg);
          if (tag == NULL) return NULL;
        }
        ScrStr *r = scr_str_to_locale_case(s, tag, dyn_strext_is(m, "toLocaleLowerCase"));
        scr_str_release(tag);
        return dyn_strext_str(r);
      }
    }
    return dyn_strext_str(dyn_strext_is(m, "toLocaleLowerCase") ? scr_str_to_lower(s) : scr_str_to_upper(s));
  }
  if (dyn_strext_is(m, "normalize")) {
    ScrStr *form = NULL;
    if (u0) form = scr_str_new("NFC", 3);
    else form = scr_dyn_string_coerce(a0);
    if (form == NULL) return NULL;
    ScrStr *r = scr_str_normalize(s, form);
    scr_str_release(form);
    return scr_exc_pending() ? (r != NULL ? (scr_str_release(r), NULL) : NULL) : dyn_strext_str(r);
  }
  if (dyn_strext_is(m, "codePointAt")) {
    double pos = scr_dyn_index_arg(args, argc, 0, 0, "codePointAt");
    if (scr_exc_pending()) return NULL;
    double len = scr_str_utf16_len(s);
    if (!(pos >= 0 && pos < len)) return scr_dyn_undefined();
    double cu = scr_str_char_code_at(s, pos);
    if (cu >= 0xD800 && cu <= 0xDBFF && pos + 1 < len) {
      double lo = scr_str_char_code_at(s, pos + 1);
      if (lo >= 0xDC00 && lo <= 0xDFFF) return scr_dyn_new_num((cu - 0xD800) * 1024 + (lo - 0xDC00) + 0x10000);
    }
    return scr_dyn_new_num(cu);
  }
  if (dyn_strext_is(m, "match") || dyn_strext_is(m, "search") || dyn_strext_is(m, "matchAll")) {
    const bool is_match = dyn_strext_is(m, "match"), is_all = dyn_strext_is(m, "matchAll");
    ScrRegex *re = dyn_strext_regex(a0);
    bool owned = false;
    if (re == NULL) {
      /* RegExpCreate(argument): ToString of it (undefined is the empty pattern), with the g flag for matchAll */
      ScrStr *pat = u0 ? scr_str_new("", 0) : scr_dyn_string_coerce_js(a0);
      if (pat == NULL) return NULL;
      ScrStr *fl = scr_str_new(is_all ? "g" : "", is_all ? 1 : 0);
      re = scr_regex_new(pat, fl);
      scr_str_release(pat);
      scr_str_release(fl);
      if (re == NULL) return NULL; /* the SyntaxError is pending */
      owned = true;
    }
    ScrDyn *res = NULL;
    if (!is_match && !is_all) {
      res = scr_dyn_new_num(scr_regex_search(s, re));
    } else if (is_all) {
      if (scr_regex_matchall_dyn_fn == NULL) scr_trap("scriptc: matchAll on a dynamic value reached a program that did not install it\n");
      res = scr_regex_matchall_dyn_fn(s, re);
    } else {
      ScrStr *fl = scr_regex_flags(re);
      const bool g = fl != NULL && memchr(fl->data, 'g', fl->len) != NULL;
      if (fl != NULL) scr_str_release(fl);
      if (!g) {
        /* RegExpExec: Node's exec-shaped result (index, input, groups, undefined for a group that did not take part), or null */
        if (scr_regex_exec_dyn_fn == NULL) scr_trap("scriptc: match on a dynamic value reached a program that did not install it\n");
        ScrDyn *arg = recv;
        res = scr_regex_exec_dyn_fn(re, &arg, 1);
      } else {
        /* The global form: a plain array of the whole matches (or null), lastIndex left 0 */
        ScrArr *rows = scr_regex_match_all(s, re);
        if (rows != NULL) {
          ScrDyn *d = scr_dyn_new_arr();
          for (size_t i = 0; i < rows->len; i++) {
            ScrArr *row = (ScrArr *)(uintptr_t)rows->data[i];
            if (row->len > 0) scr_dyn_arr_push(d, scr_dyn_new_str((ScrStr *)(uintptr_t)row->data[0]));
          }
          const size_t n = d->v.arr.len;
          scr_arr_release(rows);
          if (n == 0) { scr_dyn_release(d); d = scr_dyn_new_null(); }
          res = d;
        }
      }
    }
    if (owned) scr_regex_release(re);
    return res;
  }
  if (dyn_strext_is(m, "split")) {
    double limit = 4294967295.0;
    if (a1 != NULL && a1->kind != SCR_DYN_UNDEF) {
      double n = scr_dyn_to_number(a1);
      n = isnan(n) || isinf(n) ? (isinf(n) && n > 0 ? 4294967295.0 : 0) : trunc(n);
      limit = fmod(n < 0 ? n + 4294967296.0 * ceil(-n / 4294967296.0) : n, 4294967296.0);
    }
    ScrArr *parts;
    if (u0) {
      ScrDyn *d = scr_dyn_new_arr();
      scr_dyn_arr_push(d, scr_dyn_retain(recv));
      if (limit < 1) { scr_dyn_release(d); return scr_dyn_new_arr(); }
      return d;
    }
    ScrRegex *re = dyn_strext_regex(a0);
    if (re != NULL) {
      parts = scr_regex_split(s, re);
    } else {
      ScrStr *sep = scr_dyn_string_coerce(a0);
      if (sep == NULL) return NULL;
      parts = scr_str_split(s, sep);
      scr_str_release(sep);
    }
    if (parts == NULL) return NULL;
    ScrDyn *d = dyn_strext_arr(parts);
    if (limit < (double)d->v.arr.len) {
      ScrDyn *cut = scr_dyn_new_arr();
      for (size_t i = 0; i < (size_t)limit; i++) scr_dyn_arr_push(cut, scr_dyn_retain(d->v.arr.items[i]));
      scr_dyn_release(d);
      return cut;
    }
    return d;
  }
  if (dyn_strext_is(m, "replace") || dyn_strext_is(m, "replaceAll")) {
    const bool all = dyn_strext_is(m, "replaceAll");
    if (a1 != NULL && a1->kind == SCR_DYN_FUNC) { /* a replacer function: one call per match */
      if (scr_regex_replace_fn_dyn_fn == NULL) scr_trap("scriptc: replace with a function on a dynamic value reached a program that did not install it\n");
      ScrStr *fr = scr_regex_replace_fn_dyn_fn(s, a0 != NULL ? a0 : scr_dyn_undefined(), a1, all);
      if (fr == NULL) return NULL; /* the replacer's (or the pattern's) exception is pending */
      return dyn_strext_str(fr);
    }
    ScrStr *rep = scr_dyn_string_coerce(a1 != NULL ? a1 : scr_dyn_undefined());
    if (rep == NULL) return NULL;
    ScrRegex *re = dyn_strext_regex(a0);
    ScrStr *r;
    if (re != NULL) {
      r = all ? scr_regex_replace_all(s, re, rep) : scr_regex_replace(s, re, rep);
    } else {
      ScrStr *pat = scr_dyn_string_coerce(a0 != NULL ? a0 : scr_dyn_undefined());
      if (pat == NULL) { scr_str_release(rep); return NULL; }
      r = dyn_strext_replace_str(s, pat, rep, all);
      scr_str_release(pat);
    }
    scr_str_release(rep);
    if (scr_exc_pending()) { if (r != NULL) scr_str_release(r); return NULL; }
    return dyn_strext_str(r);
  }
  *handled = false;
  return NULL;
}
__attribute__((constructor)) static void scr_regex_install_strext_hook(void) { scr_dyn_str_ext_hook = scr_dyn_str_ext_method; }
#endif /* SCR_DYN_STREXT */
