
/* ==== lab/dynmysql codec bound: HAND PATCH, never a product ==== */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
extern volatile unsigned char scr_lab_ns_dirty;
typedef ScrDyn *(*LabEnc)(ScrClosure *, ScrDyn *, ScrDyn *, ScrDyn *);
unsigned long lab_direct_n, lab_slow_n, lab_ops_n, lab_fin_n, lab_mismatch_n;
static int lab_check, lab_plant;
static ScrStr *lab_encode_key;
enum { LABM_uint32 = 1, LABM_int32, LABM_uint64, LABM_int64, LABM_bool, LABM_fixed32, LABM_sfixed32, LABM_fixed64, LABM_sfixed64, LABM_float, LABM_double, LABM_bytes, LABM_raw, LABM_string, LABM_fork, LABM_ldelim, LABM_reset };
static void lab_report(void) {
  fprintf(stderr, "LABCODEC direct=%lu slow=%lu native_ops=%lu native_finish=%lu check=%d mismatches=%lu\n", lab_direct_n, lab_slow_n, lab_ops_n, lab_fin_n, lab_check, lab_mismatch_n);
}
__attribute__((constructor)) static void lab_init(void) {
  lab_check = getenv("LAB_CHECK") != NULL;
  lab_plant = getenv("LAB_PLANT") != NULL;
  atexit(lab_report);
}
ScrDyn *lab_encode(ScrClosure **site, int direct, ScrDyn *recv, ScrDyn *const *args, size_t argc, const char *what) {
  if (direct) {
    ScrClosure *c = *site;
    lab_direct_n++;
    return ((LabEnc)c->fn)(c, scr_dyn_retain(args[0]), scr_dyn_retain(argc > 1 ? args[1] : scr_dyn_undefined()),
                           scr_dyn_retain(argc > 2 ? args[2] : scr_dyn_undefined()));
  }
  lab_slow_n++;
  if (*site == NULL && recv->kind == SCR_DYN_FUNC) {
    if (lab_encode_key == NULL) lab_encode_key = scr_str_new("encode", 6);
    ScrDyn *f = sc_dyn_key_get_lit(recv, lab_encode_key, false);
    if (f != NULL) {
      if (f->kind == SCR_DYN_FUNC) {
        ScrClosure *c = ((ScrClosure *)f)->isdyn ? (ScrClosure *)f : f->v.fn.clo;
        *site = scr_closure_retain(c);
      }
      scr_dyn_release(f);
    }
  }
  return scr_dyn_invoke(recv, "encode", args, argc, what);
}
#ifdef LAB_WRITER
enum { LAB_NOOP, LAB_VARINT32, LAB_VARINT64, LAB_BYTE, LAB_FIXED32, LAB_FIXED64, LAB_FLOAT, LAB_DOUBLE, LAB_BYTES, LAB_STR };
typedef struct { uint32_t fn, len; int32_t next; uint64_t num; ScrDyn *ref; } LabOp;
typedef struct { int32_t head, tail; uint32_t len; } LabState;
static LabOp *lab_op; static int32_t lab_nop, lab_cap;
static LabState lab_st[256]; static int lab_nst;
static int32_t lab_head, lab_tail; static uint32_t lab_len;
static ScrDyn *lab_wobj;
static int32_t lab_new_op(uint32_t fn, uint32_t len, uint64_t num, ScrDyn *ref) {
  if (lab_nop == lab_cap) { lab_cap = lab_cap ? lab_cap * 2 : 1024; lab_op = realloc(lab_op, (size_t)lab_cap * sizeof *lab_op); }
  lab_op[lab_nop] = (LabOp){fn, len, -1, num, ref ? scr_dyn_retain(ref) : NULL};
  return lab_nop++;
}
static void lab_push(uint32_t fn, uint32_t len, uint64_t num, ScrDyn *ref) {
  int32_t i = lab_new_op(fn, len, num, ref);
  lab_op[lab_tail].next = i;
  lab_tail = i;
  lab_len += len;
}
static void lab_reset(void) {
  if (lab_nst) {
    LabState s = lab_st[--lab_nst];
    lab_head = s.head; lab_tail = s.tail; lab_len = s.len;
    return;
  }
  for (int32_t i = 0; i < lab_nop; i++) if (lab_op[i].ref) scr_dyn_release(lab_op[i].ref);
  lab_nop = 0;
  lab_head = lab_tail = lab_new_op(LAB_NOOP, 0, 0, NULL);
  lab_len = 0;
}
static uint32_t lab_u32(double d) {
  if (d >= 0 && d < 4294967296.0) return (uint32_t)d;
  if (d != d || d - d != 0) return 0;
  double m = fmod(trunc(d), 4294967296.0);
  if (m < 0) m += 4294967296.0;
  return (uint32_t)m;
}
static uint32_t lab_len32(uint32_t v) { return v < 128 ? 1 : v < 16384 ? 2 : v < 2097152 ? 3 : v < 268435456 ? 4 : 5; }
static void lab_uint32(uint32_t v) { lab_push(LAB_VARINT32, lab_len32(v), v, NULL); }
static void lab_die(const char *why) { fprintf(stderr, "LABCODEC unsupported: %s\n", why); abort(); }
static uint64_t lab_long(ScrDyn *v) {
  if (v->kind == SCR_DYN_NUM) {
    double n = v->v.num;
    if (n == 0) return 0;
    int neg = n < 0;
    if (neg) n = -n;
    uint32_t lo = lab_u32(n);
    uint32_t hi = lab_u32((n - lo) / 4294967296.0);
    uint64_t x = ((uint64_t)hi << 32) | lo;
    return neg ? (uint64_t)0 - x : x;
  }
  if (v->kind == SCR_DYN_OBJ) {
    ScrDyn *lo = scr_dyn_obj_get(v, "low", 3), *hi = scr_dyn_obj_get(v, "high", 4);
    if (lo && hi) return ((uint64_t)lab_u32(scr_dyn_to_number(hi)) << 32) | lab_u32(scr_dyn_to_number(lo));
  }
  lab_die("int64 value");
  return 0;
}
static void lab_int64(ScrDyn *v) {
  uint64_t x = lab_long(v), y = x;
  uint32_t n = 1;
  while (y > 127) { y >>= 7; n++; }
  lab_push(LAB_VARINT64, n, x, NULL);
}
static void lab_apply(int m, ScrDyn *const *args) {
  lab_ops_n++;
  switch (m) {
  case LABM_uint32: lab_uint32(lab_u32(scr_dyn_to_number(args[0]))); return;
  case LABM_int32: {
    int32_t v = (int32_t)lab_u32(scr_dyn_to_number(args[0]));
    if (v < 0) { double d = v; ScrDyn tmp = {.kind = SCR_DYN_NUM, .v.num = d}; lab_int64(&tmp); }
    else lab_uint32((uint32_t)v);
    return;
  }
  case LABM_uint64: case LABM_int64: lab_int64(args[0]); return;
  case LABM_bool: lab_push(LAB_BYTE, 1, scr_dyn_truthy(args[0]) ? 1 : 0, NULL); return;
  case LABM_fixed32: case LABM_sfixed32: lab_push(LAB_FIXED32, 4, lab_u32(scr_dyn_to_number(args[0])), NULL); return;
  case LABM_fixed64: case LABM_sfixed64: {
    uint64_t x = lab_long(args[0]);
    lab_push(LAB_FIXED32, 4, (uint32_t)x, NULL);
    lab_push(LAB_FIXED32, 4, (uint32_t)(x >> 32), NULL);
    return;
  }
  case LABM_float: { float f = (float)scr_dyn_to_number(args[0]); uint32_t u; memcpy(&u, &f, 4); lab_push(LAB_FIXED32, 4, u, NULL); return; }
  case LABM_double: { double f = scr_dyn_to_number(args[0]); uint64_t u; memcpy(&u, &f, 8); lab_push(LAB_DOUBLE, 8, u, NULL); return; }
  case LABM_bytes: case LABM_raw: {
    ScrDyn *v = args[0];
    if (v->kind != SCR_DYN_BYTES) lab_die("bytes value");
    uint32_t n = (uint32_t)v->v.bytes->len;
    if (m == LABM_bytes) lab_uint32(n);
    if (n) lab_push(LAB_BYTES, n, 0, v);
    return;
  }
  case LABM_string: {
    ScrDyn *v = args[0];
    if (v->kind != SCR_DYN_STR) lab_die("string value");
    uint32_t n = v->v.str->len;
    lab_uint32(n);
    if (n) lab_push(LAB_STR, n, 0, v);
    return;
  }
  case LABM_fork:
    if (lab_nst == 256) lab_die("fork depth");
    lab_st[lab_nst++] = (LabState){lab_head, lab_tail, lab_len};
    lab_head = lab_tail = lab_new_op(LAB_NOOP, 0, 0, NULL);
    lab_len = 0;
    return;
  case LABM_ldelim: {
    int32_t head = lab_head, tail = lab_tail;
    uint32_t n = lab_len;
    lab_reset();
    lab_uint32(n);
    if (n) { lab_op[lab_tail].next = lab_op[head].next; lab_tail = tail; lab_len += n; }
    return;
  }
  case LABM_reset: lab_reset(); return;
  default: lab_die("writer method");
  }
}
static ScrDyn *lab_buffer(void) {
  ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)lab_len);
  uint8_t *out = b->data;
  size_t o = 0;
  for (int32_t i = lab_op[lab_head].next; i >= 0; i = lab_op[i].next) {
    const LabOp *p = &lab_op[i];
    uint64_t x = p->num;
    switch (p->fn) {
    case LAB_VARINT32: case LAB_VARINT64: { size_t t = o; while (x > 127) { out[t++] = (uint8_t)((x & 127) | 128); x >>= 7; } out[t] = (uint8_t)x; break; }
    case LAB_BYTE: out[o] = (uint8_t)x; break;
    case LAB_FIXED32: for (int k = 0; k < 4; k++) out[o + k] = (uint8_t)(x >> (8 * k)); break;
    case LAB_DOUBLE: for (int k = 0; k < 8; k++) out[o + k] = (uint8_t)(x >> (8 * k)); break;
    case LAB_BYTES: memcpy(out + o, p->ref->v.bytes->data, p->len); break;
    case LAB_STR: memcpy(out + o, p->ref->v.str->data, p->len); break;
    default: break;
    }
    o += p->len;
  }
  ScrDyn *d = scr_dyn_new_bytes_ref(b);
  d->buffer = true;
  scr_bytes_release(b);
  return d;
}
void lab_guard(ScrDyn *x, const char *method) {
  if (x == lab_wobj && !scr_lab_ns_dirty) return;
  scr_dyn_invoke_guard(x, method);
}
ScrDyn *lab_w(int m, const char *name, ScrDyn *x, ScrDyn *const *args, size_t argc, const char *what) {
  if (x != lab_wobj || scr_lab_ns_dirty) return scr_dyn_invoke(x, name, args, argc, what);
  if (lab_check) {
    lab_apply(m, args);
    return scr_dyn_invoke(x, name, args, argc, what);
  }
  lab_apply(m, args);
  return scr_dyn_retain(x);
}
/* the reset of the shared writer at the top of an encode: the first one takes the object over */
ScrDyn *lab_shared_reset(ScrDyn *x, const char *what) {
  if (lab_wobj == NULL && !scr_lab_ns_dirty) lab_wobj = scr_dyn_retain(x);
  return lab_w(LABM_reset, "reset", x, NULL, 0, what);
}
ScrDyn *lab_finish(ScrDyn *x, const char *what) {
  if (x != lab_wobj || scr_lab_ns_dirty) return scr_dyn_invoke(x, "finish", NULL, 0, what);
  lab_fin_n++;
  ScrDyn *mine = lab_buffer();
  if (!lab_check) return mine;
  ScrDyn *real = scr_dyn_invoke(x, "finish", NULL, 0, what);
  if (lab_plant && mine->v.bytes->len) mine->v.bytes->data[0] ^= 1;
  if (real == NULL || real->kind != SCR_DYN_BYTES || real->v.bytes->len != mine->v.bytes->len ||
      memcmp(real->v.bytes->data, mine->v.bytes->data, mine->v.bytes->len) != 0)
    lab_mismatch_n++;
  scr_dyn_release(mine);
  return real;
}
#endif
