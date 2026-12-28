# lab/dynmysql, a measurement and not a compiler change. patch-exact.py x <dir of kept C>: typed read heads (integer and range test) plus
# the versioned executeStart loop that hands back to the generated one. The notes below describe the arms of the script it was cut from.
# a (P): mysql2's Packet fields as typed slots while a row is decoded: offset held as a raw double, the read* calls of BinaryRow.next and readCode
#        done in C, and PacketParser.executeStart's offsets as raw doubles.
# b (P+C): P, and the ColumnDefinition members that are not getters read once per column instead of once per row.
# LABCHECK=1 at run time runs the original method beside every typed read and counts differences; LABPLANT=1 also shifts the typed offset by one.
# g: P with the guard a compiler would need: no own property shadowing the read method, and every call out (the string decode too) drops the typed
#    state, so the class and kind checks run again.
# m: NOT at the call sites: the read methods themselves get a typed head behind the guard (dispatch, argument boxing and the callers stay as they
#    are), plus the executeStart loop. What a design that only compiles a second body per method would get.
# n: m for the numeric reads only (no readLengthCodedString, no executeStart). e: the executeStart loop only.
# f: the form the typed-body pass can actually emit: numeric reads; readLengthCodedString over a readLengthCodedNumber that BAILS to the original
#    method on a first byte >= 251 (the offset untouched); the packet loop with only start, end and this typed, every other access done as the
#    generated code does it (property writes by name, readPacketLength and onPacket called).
# Every edit asserts that it matched. Counters print at exit so the reach of each path is a fact of the run.
import glob, os, re, sys

arm, d = sys.argv[1], sys.argv[2]


def die(m):
    sys.exit('patch-rowp: ' + m)


def clean(s):
    return re.sub(r' /\* /[^\n]*?\*/(?=\n)', '', s)


paths = [p for p in sorted(glob.glob(os.path.join(d, '*.c'))) if not p.endswith('.icu.c')]
files = {p: clean(open(p, encoding='utf-8', errors='surrogateescape').read()) for p in paths}
scrh_path = glob.glob(os.path.join(d, '*.scrh'))[0]
scrh = open(scrh_path, encoding='utf-8', errors='surrogateescape').read()


def func(namepat):
    found = []
    for p, src in files.items():
        for m in re.finditer(r'^[A-Za-z][^\n;]*?\b(' + namepat + r')\(([^\n]*)\) \{[^\n]*\n', src, re.M):
            found.append((p, m.group(1), m.start(), src.index('\n}\n', m.start()) + 3))
    if len(found) != 1:
        die('%d definitions of %s' % (len(found), namepat))
    return found[0]


def body(f):
    return files[f[0]][f[2]:f[3]]


nx = func(r'sc_f__x25__x25_m\d+__x25_cx\d+_BinaryRow_next_x25_0')
rc = func(r'sc_f__x25_fn_\w+_readCode')
ex = func(r'sc_f__x25__x25_m\d+_PacketParser_executeStart_x25_0')
rl = func(r'sc_f__x25__x25_m\d+_Packet_readLengthCodedString_x25_0')

m = re.search(r'return \((sc_o__x25_m\d+_Packet) \*\)scr_dyn_objinst_unbox\(d, (\d+), (\d+),', ''.join(files.values()))
if not m:
    die('Packet class check not found')
pkt, pk_lo, pk_hi = m.group(1), m.group(2), m.group(3)
pkt_release = 'sc_release__' + pkt[len('sc_o__'):]
pa = re.search(r'return \((sc_o__x25_m\d+_PacketParser) \*\)scr_dyn_objinst_unbox\(d, (\d+), (\d+),', ''.join(files.values()))
if not pa:
    die('PacketParser class check not found')
par, pa_lo, pa_hi = pa.group(1), pa.group(2), pa.group(3)
par_release = 'sc_release__' + par[len('sc_o__'):]

lits = re.findall(r'\(ScrStr \*\)&(sc_lit_\d+)', body(rl))
if len(lits) < 3:
    die('readLengthCodedString literals: %s' % lits)
lit_max, lit_short, lit_decode = lits[0], lits[1], lits[2]
bag = re.search(r'scr_dyn_retain\((sc_g_m\d+__x25_exportsbag)\)', body(rl))
init = re.search(r'(sc_f__x25_init_\d+)\(\);', body(rl))
if not bag or not init:
    die('StringParser exports not found')
thiscall = re.search(r'(sc_f__x25_dyncallthis_\d+)\(\w+, sc_t\d+, sc_t\d+\);', body(ex))
if not thiscall:
    die('onPacket call not found')
length_lit = re.search(r'SCR_STR_LIT\(7\) (sc_lit_\d+) =\s*\{[^}]*"length"', ''.join(files.values()))
if not length_lit:
    die('"length" literal not found')

LAB = r'''
/* ==== lab/dynmysql P bound: HAND PATCH, never a product ==== */
static struct { ScrDyn *box; @PKT@ *p; const uint8_t *data; size_t len; double off; } lab_pk;
static unsigned long long lab_typed, lab_fall, lab_checked, lab_mismatch, lab_pkts, lab_exfall, lab_colhit, lab_colmiss, lab_bail;
static int lab_check, lab_plant;
static unsigned long long x_entry_ok, x_entry_no, x_pk, x_done, x_partial, x_large, x_type, x_exc, x_badoff;
static void lab_report(void) {
  const char *path = getenv("LABOUT");
  FILE *f = path != NULL ? fopen(path, "a") : stderr;
  if (f == NULL) return;
  fprintf(f, "labexact read_typed=%llu read_bail=%llu read_fallback=%llu read_badoffset=%llu loop_entry=%llu loop_entry_refused=%llu loop_packets=%llu loop_done=%llu exit_partial=%llu exit_large=%llu exit_type=%llu exit_exception=%llu\n",
          lab_typed, lab_bail, lab_fall, x_badoff, x_entry_ok, x_entry_no, x_pk, x_done, x_partial, x_large, x_type, x_exc);
  if (f != stderr) fclose(f);
}
__attribute__((constructor)) static void lab_init(void) { lab_check = getenv("LABCHECK") != NULL; lab_plant = getenv("LABPLANT") != NULL; atexit(lab_report); }
void lab_sync(void) {
  if (lab_pk.box == NULL) return;
  ScrDyn *old = lab_pk.p->sc_fld_offset;
  lab_pk.p->sc_fld_offset = scr_dyn_new_num(lab_pk.off);
  scr_dyn_release(old);
  @PKTREL@(lab_pk.p);
  scr_dyn_release(lab_pk.box);
  lab_pk.box = NULL;
}
static bool lab_load(ScrDyn *x) {
  if (lab_pk.box == x) return true;
  lab_sync();
  if (!scr_dyn_objinst_is(x, @PKLO@, @PKHI@)) return false;
  @PKT@ *p = (@PKT@ *)scr_dyn_objinst_unbox(x, @PKLO@, @PKHI@, NULL, "Packet");
  if (p->sc_fld_offset->kind != SCR_DYN_NUM || p->sc_fld_buffer->kind != SCR_DYN_BYTES) { @PKTREL@(p); return false; }
  lab_pk.box = scr_dyn_retain(x); lab_pk.p = p;
  lab_pk.data = (const uint8_t *)p->sc_fld_buffer->v.bytes->data; lab_pk.len = p->sc_fld_buffer->v.bytes->len;
  lab_pk.off = p->sc_fld_offset->v.num;
  return true;
}
static inline uint32_t lab_le(size_t at, int n) {
  uint32_t v = 0;
  for (int k = 0; k < n; k++) v |= (uint32_t)lab_pk.data[at + k] << (8 * k);
  return v;
}
/* the length-coded number at the offset: 1 = in *n, 2 = NULL, 0 = a form this lab leaves to the method */
static int lab_lcn(double *n) {
  size_t o = (size_t)lab_pk.off;
  if (o + 9 > lab_pk.len && o >= lab_pk.len) return 0;
  uint8_t b = lab_pk.data[o];
#ifdef LAB_GRAMMAR
  if (b >= 251) { lab_bail++; return 0; }
#endif
  if (b < 251) { *n = b; lab_pk.off += 1; return 1; }
  if (b == 0xfb) { lab_pk.off += 1; return 2; }
  if (b == 0xfc && o + 3 <= lab_pk.len) { *n = lab_le(o + 1, 2); lab_pk.off += 3; return 1; }
  if (b == 0xfd && o + 4 <= lab_pk.len) { *n = lab_le(o + 1, 3); lab_pk.off += 4; return 1; }
  return 0;
}
#ifdef LAB_METHOD
static void lab_store(void) {
  if (lab_pk.box == NULL) return;
  ScrDyn *old = lab_pk.p->sc_fld_offset;
  lab_pk.p->sc_fld_offset = scr_dyn_new_num(lab_pk.off);
  scr_dyn_release(old);
  lab_pk.box = NULL;
}
#endif
static ScrDyn *lab_decode(ScrDyn *enc, double n, double start, double end) {
  @INIT@();
  ScrDyn *ex = scr_dyn_retain(@BAG@);
  ScrDyn *max = sc_dyn_key_get_lit(ex, (ScrStr *)&@LMAX@, true);
  bool is_short = n <= scr_dyn_to_number(max);
  scr_dyn_release(max);
  ScrDyn *fn = sc_dyn_key_get_lit(ex, is_short ? (ScrStr *)&@LSHORT@ : (ScrStr *)&@LDEC@, true);
  ScrDyn *args[4] = { scr_dyn_retain(lab_pk.p->sc_fld_buffer), scr_dyn_retain(enc), scr_dyn_new_num(start), scr_dyn_new_num(end) };
#ifdef LAB_GUARD
  lab_sync();
#endif
#ifdef LAB_METHOD
  lab_store();
#endif
  ScrDyn *r = scr_dyn_call(fn, args, 4, is_short ? "StringParser.decodeShort" : "StringParser.decode");
  for (int k = 0; k < 4; k++) scr_dyn_release(args[k]);
  scr_dyn_release(fn); scr_dyn_release(ex);
  return r;
}
enum { LR_int8 = 0, LR_sint8, LR_int16, LR_sint16, LR_int32, LR_sint32, LR_int64n, LR_sint64n, LR_int64, LR_sint64, LR_lcs, LR_lcb };
/* the typed read; NULL with *no set when this lab does not cover the case (the offset is untouched then) */
static ScrDyn *lab_raw(int m, ScrDyn *const *args, size_t argc, bool *no) {
  size_t o = (size_t)lab_pk.off;
  double start = lab_pk.off;
  *no = false;
  switch (m) {
  case LR_int8: if (o + 1 > lab_pk.len) break; lab_pk.off += 1; return scr_dyn_new_num(lab_pk.data[o]);
  case LR_sint8: if (o + 1 > lab_pk.len) break; lab_pk.off += 1; return scr_dyn_new_num((int8_t)lab_pk.data[o]);
  case LR_int16: if (o + 2 > lab_pk.len) break; lab_pk.off += 2; return scr_dyn_new_num(lab_le(o, 2));
  case LR_sint16: if (o + 2 > lab_pk.len) break; lab_pk.off += 2; return scr_dyn_new_num((int16_t)lab_le(o, 2));
  case LR_int32: if (o + 4 > lab_pk.len) break; lab_pk.off += 4; return scr_dyn_new_num(lab_le(o, 4));
  case LR_sint32: if (o + 4 > lab_pk.len) break; lab_pk.off += 4; return scr_dyn_new_num((int32_t)lab_le(o, 4));
  case LR_int64n: case LR_sint64n: case LR_int64: case LR_sint64: {
    if (o + 8 > lab_pk.len) break;
    uint32_t lo = lab_le(o, 4), hi = lab_le(o + 4, 4);
    double v = (double)lo + 4294967296.0 * ((m == LR_sint64n || m == LR_sint64) ? (double)(int32_t)hi : (double)hi);
    if ((m == LR_int64 || m == LR_sint64) && !(v <= 9007199254740991.0 && v >= -9007199254740991.0)) break;
    lab_pk.off += 8; return scr_dyn_new_num(v);
  }
  case LR_lcs: {
    double n;
    int k = lab_lcn(&n);
    if (k == 0) break;
    if (k == 2) return scr_dyn_new_null();
    double s = lab_pk.off;
    if (s + n > (double)lab_pk.len) { lab_pk.off = start; break; }
    lab_pk.off += n;
    return lab_decode(argc > 0 ? args[0] : scr_dyn_undefined(), n, s, s + n);
  }
  default: break;
  }
  lab_pk.off = start;
  *no = true;
  return NULL;
}
#ifdef LAB_METHOD
static bool lab_m(@PKT@ *p, int m, ScrDyn *enc, ScrDyn **out) {
  if (p->sc_fld_offset->kind != SCR_DYN_NUM || p->sc_fld_buffer->kind != SCR_DYN_BYTES) { lab_fall++; return false; }
  { double o = p->sc_fld_offset->v.num;
    if (!(o >= 0 && o <= (double)p->sc_fld_buffer->v.bytes->len && o == (double)(size_t)o)) { x_badoff++; return false; } }
  lab_pk.box = scr_dyn_undefined(); lab_pk.p = p;
  lab_pk.data = (const uint8_t *)p->sc_fld_buffer->v.bytes->data; lab_pk.len = p->sc_fld_buffer->v.bytes->len;
  lab_pk.off = p->sc_fld_offset->v.num;
  bool no;
  ScrDyn *args[1] = { enc };
  *out = lab_raw(m, args, enc != NULL ? 1 : 0, &no);
  if (no) { lab_fall++; lab_pk.box = NULL; return false; }
  lab_store();
  lab_typed++;
  return true;
}
#endif
static bool lab_same(const ScrDyn *a, const ScrDyn *b) {
  if (a == NULL || b == NULL) return a == b;
  if (a->kind != b->kind) return false;
  if (a->kind == SCR_DYN_NUM) return a->v.num == b->v.num;
  if (a->kind == SCR_DYN_STR) return a->v.str->len == b->v.str->len && memcmp(a->v.str->data, b->v.str->data, a->v.str->len) == 0;
  return a->kind == SCR_DYN_NULL || a->kind == SCR_DYN_UNDEF;
}
ScrDyn *lab_read(int m, const char *name, ScrDyn *x, ScrDyn *const *args, size_t argc, const char *what) {
  if (!lab_load(x)) { lab_fall++; return scr_dyn_invoke(x, name, args, argc, what); }
#ifdef LAB_GUARD
  if (lab_pk.p->sc_fld__x25_props != NULL && scr_dyn_class_ops != NULL && scr_dyn_class_ops->objinst_own_shadows(x, name, strlen(name))) {
    lab_fall++; lab_sync(); return scr_dyn_invoke(x, name, args, argc, what);
  }
#endif
  double before = lab_pk.off;
  bool no;
  ScrDyn *r = lab_raw(m, args, argc, &no);
  if (no) { lab_fall++; lab_sync(); return scr_dyn_invoke(x, name, args, argc, what); }
  lab_typed++;
  if (!lab_check) return r;
  double after = lab_pk.off + (lab_plant ? 1 : 0);
  lab_pk.off = before;
  @PKT@ *p = (@PKT@ *)scr_dyn_objinst_unbox(x, @PKLO@, @PKHI@, NULL, "Packet");
  lab_sync();
  ScrDyn *real = scr_dyn_invoke(x, name, args, argc, what);
  lab_checked++;
  if (!lab_same(r, real) || p->sc_fld_offset->kind != SCR_DYN_NUM || p->sc_fld_offset->v.num != after) lab_mismatch++;
  @PKTREL@(p);
  scr_dyn_release(r);
  return real;
}
static SCR_STR_LIT(11) lk_seq = { SCR_STR_IMMORTAL, 10, 10u, "sequenceId" };
static SCR_STR_LIT(11) lk_num = { SCR_STR_IMMORTAL, 10, 10u, "numPackets" };
static SCR_STR_LIT(7) lk_buf = { SCR_STR_IMMORTAL, 6, 6u, "buffer" };
static SCR_STR_LIT(6) lk_start = { SCR_STR_IMMORTAL, 5, 5u, "start" };
static SCR_STR_LIT(7) lk_off = { SCR_STR_IMMORTAL, 6, 6u, "offset" };
static SCR_STR_LIT(4) lk_end = { SCR_STR_IMMORTAL, 3, 3u, "end" };
static bool lab_put(ScrDyn *o, ScrStr *k, ScrDyn *v) {
  scr_dyn_key_set(o, k, v);
  scr_dyn_release(v);
  return !scr_exc_pending();
}
/* whole packets with start/end as doubles; every exit leaves *pstart where today's loop continues. true = an exception is pending */
static bool lab_loop(ScrDyn *self, ScrDyn *chunk, ScrDyn **pstart, ScrDyn *vend) {
  if (chunk->kind != SCR_DYN_BYTES || (*pstart)->kind != SCR_DYN_NUM || vend->kind != SCR_DYN_NUM || !scr_dyn_objinst_is(self, @PALO@, @PAHI@)) { x_entry_no++; return false; }
  x_entry_ok++;
  @PAR@ *q = (@PAR@ *)scr_dyn_objinst_unbox(self, @PALO@, @PAHI@, NULL, "PacketParser");
  const uint8_t *data = (const uint8_t *)chunk->v.bytes->data;
  double size = (double)chunk->v.bytes->len, s = (*pstart)->v.num, end = vend->v.num;
  bool exc = false;
  for (;;) {
    if (!(end - s >= 3)) { x_done++; break; }
    if (!(s >= 0 && end <= size && s == (double)(size_t)s)) { x_type++; break; }
    ScrDyn *len = @RPL@(scr_dyn_retain(chunk), s);
    if (scr_exc_pending()) { if (len != NULL) scr_dyn_release(len); exc = true; break; }
    scr_ord_note(q->sc_ord, 4);
    { ScrDyn *old = q->sc_fld_length; q->sc_fld_length = len; scr_dyn_release(old); }
    if (q->sc_fld_length->kind != SCR_DYN_NUM || q->sc_fld_packetHeaderLength->kind != SCR_DYN_NUM) { x_type++; break; }
    if (!(end - s >= q->sc_fld_length->v.num + q->sc_fld_packetHeaderLength->v.num)) { x_partial++; break; }
    if (!(s + 3 < end)) { x_type++; break; }
    if (!(q->sc_fld_length->v.num < @MAXLEN@)) { x_large++; break; }
    if (q->sc_fld_largePacketParts->kind != SCR_DYN_ARR) { x_type++; break; }
    ScrDyn *cnt = sc_dyn_key_get(q->sc_fld_largePacketParts, (ScrStr *)&@LLEN@, false);
    if (scr_exc_pending()) { if (cnt != NULL) scr_dyn_release(cnt); exc = true; break; }
    bool empty = cnt->kind == SCR_DYN_NUM && cnt->v.num == 0;
    scr_dyn_release(cnt);
    if (!empty) { x_large++; break; }
    double seq = data[(size_t)s + 3];
    double stop = s + q->sc_fld_packetHeaderLength->v.num + q->sc_fld_length->v.num;
    ScrDyn *box = scr_dyn_retain(q->sc_fld__reusablePacket);
    if (!(lab_put(box, (ScrStr *)&lk_seq, scr_dyn_new_num(seq)) && lab_put(box, (ScrStr *)&lk_num, scr_dyn_new_num(1)) &&
          lab_put(box, (ScrStr *)&lk_buf, scr_dyn_retain(chunk)) && lab_put(box, (ScrStr *)&lk_start, scr_dyn_new_num(s)) &&
          lab_put(box, (ScrStr *)&lk_off, scr_dyn_new_num(s + 4)) && lab_put(box, (ScrStr *)&lk_end, scr_dyn_new_num(stop)))) {
      scr_dyn_release(box); exc = true; break;
    }
    x_pk++;
    ScrDyn *r = @THISCALL@(scr_dyn_retain(self), scr_dyn_retain(q->sc_fld_onPacket), box);
    if (r != NULL) scr_dyn_release(r);
    if (scr_exc_pending()) { exc = true; break; }
    if (q->sc_fld_length->kind == SCR_DYN_NUM && q->sc_fld_packetHeaderLength->kind == SCR_DYN_NUM) {
      s += q->sc_fld_packetHeaderLength->v.num + q->sc_fld_length->v.num;
    } else {
      /* onPacket changed a type: the full addition, and today's loop takes it from its condition */
      x_type++;
      ScrDyn *add = scr_dyn_add(q->sc_fld_packetHeaderLength, q->sc_fld_length);
      ScrDyn *from = scr_dyn_new_num(s);
      ScrDyn *next = scr_exc_pending() ? NULL : scr_dyn_add(from, add);
      scr_dyn_release(from);
      if (add != NULL) scr_dyn_release(add);
      @PARREL@(q);
      if (next == NULL) { x_exc++; return true; }
      scr_dyn_release(*pstart); *pstart = next;
      if (scr_exc_pending()) { x_exc++; return true; }
      return false;
    }
  }
  @PARREL@(q);
  if (exc) { x_exc++; return true; }
  { ScrDyn *old = *pstart; *pstart = scr_dyn_new_num(s); scr_dyn_release(old); }
  return false;
}
'''

rpl = re.search(r'(sc_f__x25_m\d+_readPacketLength_x25_0)\(', body(ex))
if not rpl:
    die('readPacketLength call not found')
sub_map = {'@PKT@': pkt, '@PKTREL@': pkt_release, '@PKLO@': pk_lo, '@PKHI@': pk_hi, '@PAR@': par, '@PARREL@': par_release, '@PALO@': pa_lo,
           '@PAHI@': pa_hi, '@INIT@': init.group(1), '@BAG@': bag.group(1), '@LMAX@': lit_max, '@LSHORT@': lit_short, '@LDEC@': lit_decode,
           '@LLEN@': length_lit.group(1), '@RPL@': rpl.group(1), '@THISCALL@': thiscall.group(1)}
mx = re.search(r'\bsc_g_m\d+_MAX_PACKET_LENGTH\b', body(ex))
if not mx:
    die('MAX_PACKET_LENGTH not found')
sub_map['@MAXLEN@'] = mx.group(0)
for k, v in sub_map.items():
    LAB = LAB.replace(k, v)

METHODS = {'readInt8': 'int8', 'readSInt8': 'sint8', 'readInt16': 'int16', 'readSInt16': 'sint16', 'readInt32': 'int32', 'readSInt32': 'sint32',
           'readInt64JSNumber': 'int64n', 'readSInt64JSNumber': 'sint64n', 'readInt64': 'int64', 'readSInt64': 'sint64',
           'readLengthCodedString': 'lcs'}
counts = {}


def reads(s):
    def one(m):
        fn, recv, name, args, argc, what = m.groups()
        if name not in METHODS:
            return m.group(0)
        counts[name] = counts.get(name, 0) + 1
        return 'lab_read(%d, "%s", %s, %s, %s, %s)' % (list(METHODS).index(name), name, recv, args, argc, what)
    return re.sub(r'(scr_dyn_invoke|scr_dyn_invoke_bufnum)\((sc_t\d+), "(\w+)", (\w+), (\d+), ("[^"]*")\)', one, s)


# the enum above must follow METHODS
assert list(METHODS)[:11] == ['readInt8', 'readSInt8', 'readInt16', 'readSInt16', 'readInt32', 'readSInt32', 'readInt64JSNumber',
                              'readSInt64JSNumber', 'readInt64', 'readSInt64', 'readLengthCodedString']

lit_text = {m.group(1): m.group(2) for src in files.values() for m in
            re.finditer(r'^(?:const )?SCR_STR_LIT\(\d+\) (sc_lit_\d+) =\s*\{[^\n]*?"((?:[^"\\\n]|\\.)*)" \};', src, re.M)}
GETTERS = {'table', 'schema', 'db', 'name', 'orgName', 'orgTable', 'catalog'}
col_sites = {}


def columns(s, label):
    fields = set(re.findall(r'ScrDyn \*(sc_t\d+) = (?:scr_dyn_retain\()?sc_l_field_0\)?;', s))
    keys = dict(re.findall(r'ScrStr \*(sc_t\d+) = \(ScrStr \*\)&(sc_lit_\d+);', s))

    def one(m):
        recv, key, flag = m.groups()
        if recv not in fields or key not in keys:
            return m.group(0)
        name = lit_text.get(keys[key])
        if name is None or name in GETTERS:
            return m.group(0)
        col_sites.setdefault(label, []).append(name)
        return 'lab_col(%s, %s, %s)' % (recv, key, flag)
    return re.sub(r'\bsc_dyn_key_get_lit\((sc_t\d+), (sc_t\d+), (true|false)\)', one, s)


COL = r'''
/* P+C: a column's plain members, read once per column (the entry holds the column, so its address is not reused) */
static struct { ScrDyn *f; ScrStr *k; ScrDyn *v; } lab_cols[1024];
ScrDyn *lab_col(ScrDyn *f, ScrStr *k, bool flag) {
  size_t h = (((uintptr_t)f >> 4) * 31 + ((uintptr_t)k >> 3)) & 1023;
  if (lab_cols[h].f == f && lab_cols[h].k == k) { lab_colhit++; return scr_dyn_retain(lab_cols[h].v); }
  ScrDyn *v = sc_dyn_key_get_lit(f, k, flag);
  if (v == NULL) return v;
  lab_colmiss++;
  if (lab_cols[h].f != NULL) { scr_dyn_release(lab_cols[h].f); scr_dyn_release(lab_cols[h].v); }
  lab_cols[h].f = scr_dyn_retain(f); lab_cols[h].k = k; lab_cols[h].v = scr_dyn_retain(v);
  return v;
}
'''

def method_heads():
    heads = []
    names = list(METHODS)
    for p, src in files.items():
        for m in re.finditer(r'^ScrDyn \* ?(sc_f__x25__x25_m\d+_Packet_(read\w+?)(?:_x25_\d+)?)\((' + pkt + r' \*(\w+)(?:, [^\n)]*)?)\) \{[^\n]*\n', src, re.M):
            fn, name, params, this = m.groups()
            if name not in METHODS or arm == 'e' or (arm == 'n' and name == 'readLengthCodedString'):
                continue
            rel, enc, setup, drop = ['%s(%s);' % (pkt_release, this)], 'NULL', '', ''
            for part in params.split(', ')[1:]:
                typ, var = part.rsplit(' ', 1)
                star = var.startswith('*')
                var = var.lstrip('*')
                if typ == 'ScrStr' and star:
                    rel.append('scr_str_release(%s);' % var)
                    if name == 'readLengthCodedString':
                        setup, enc, drop = 'ScrDyn *lab_e = scr_dyn_new_str(%s); ' % var, 'lab_e', 'scr_dyn_release(lab_e); '
                elif typ == 'ScrDyn' and star:
                    rel.append('scr_dyn_release(%s);' % var)
                    if name == 'readLengthCodedString':
                        enc = var
                else:
                    die('parameter %s of %s' % (part, fn))
            code = '  { %sScrDyn *lab_r; bool lab_ok = lab_m(%s, %d, %s, &lab_r); %sif (lab_ok) { %s return lab_r; } }\n' % (
                setup, this, names.index(name), enc, drop, ' '.join(rel))
            heads.append((p, m.end(), code, fn))
    return heads


heads = method_heads()
if len(heads) < 8:
    die('method heads: %s' % [h[3] for h in heads])
ex_b = body(ex)
eh = re.match(r'[^\n]*?\(ScrDyn \*(\w+), ScrDyn \*(\w+)\) \{', ex_b)
if not eh:
    die('executeStart signature')
loop_at = ex_b.find('\n  for (;;) {\n')
out = re.search(r'goto (sc_ul\d+_0);', ex_b[loop_at:]) if loop_at >= 0 else None
if not out or 'sc_l_start_0' not in ex_b or 'sc_l_end_0' not in ex_b:
    die('the loop of executeStart was not found')
call = '  if (lab_loop(%s, %s, &sc_l_start_0, sc_l_end_0)) goto %s;\n' % (eh.group(1), eh.group(2), out.group(1))
heads.append((ex[0], ex[2] + loop_at + 1, call, ex[1]))
for p in {h[0] for h in heads}:
    src = files[p]
    for _, at, code, _fn in sorted([h for h in heads if h[0] == p], key=lambda h: h[1], reverse=True):
        src = src[:at] + code + src[at:]
    inc = re.search(r'^#include "[^"]*\.scrh"\n', src, re.M)
    pro = '\nbool lab_m(%s *p, int m, ScrDyn *enc, ScrDyn **out);\n' % pkt
    if p == ex[0]:
        pro += 'static bool lab_loop(ScrDyn *self, ScrDyn *chunk, ScrDyn **pstart, ScrDyn *vend);\n'
    files[p] = src[:inc.end()] + pro + src[inc.end():]
files[ex[0]] += '\n#define LAB_METHOD 1\n#define LAB_GRAMMAR 1\n' + LAB.replace('static bool lab_m(', 'bool lab_m(')
for p, src in files.items():
    open(p, 'w', encoding='utf-8', errors='surrogateescape').write(src)
print('patch-exact: method heads %s; loop in %s, exception label %s' % ([h[3].split('_Packet_')[-1] for h in heads[:-1]], ex[1], out.group(1)))
sys.exit(0)
