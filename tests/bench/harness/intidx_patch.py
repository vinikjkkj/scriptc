# lab/cpucore: intidx_patch.py DIR VARIANT : hand-rewrite the phash byte writers of the kept C as an integer-index pass would.
# v1 = integer counter and indices, helpers still take doubles; v2 = v1 + byte store and charCodeAt by integer index;
# v3 = v2 + one range check before the loop; check = v3 that verifies every byte against the ordinary path and aborts.
import re, sys, glob
d, v = sys.argv[1], sys.argv[2]
assert v in ('v1', 'v2', 'v3', 'check')

PRELUDE = r'''
static inline int scr_lab_int(double x) { return x >= -9007199254740992.0 && x <= 9007199254740992.0 && (double)(int64_t)x == x; }
static inline void scr_lab_set(ScrBytes *b, int64_t n, uint8_t c) {
  if (__builtin_expect(b->elem == SCR_BYTES_U8 && (uint64_t)n < (uint64_t)b->len, 1)) b->data[n] = c;
  else scr_bytes_set(b, (double)n, (double)c);
}
'''

def ascii_body(name, head):
    if v == 'v1':
        loop = '''  for (int64_t i = a; i < e; i++) {
    int64_t at = o + (i - a);
    scr_bytes_set_inl(sc_l_out_0, (double)at, scr_str_code_in_span(sc_l_str_0, (double)i, span));
  }'''
    else:
        loop = '''  for (int64_t i = a; i < e; i++) {
    int64_t at = o + (i - a);
    if (__builtin_expect(i >= 0 && i < ispan, 1)) scr_lab_set(sc_l_out_0, at, (uint8_t)sc_l_str_0->data[i]);
    else scr_bytes_set_inl(sc_l_out_0, (double)at, scr_str_code_in_span(sc_l_str_0, (double)i, span));
  }'''
        if v in ('v3', 'check'):
            hoisted = '''  if (__builtin_expect(sc_l_out_0->elem == SCR_BYTES_U8 && a >= 0 && e <= ispan && o >= 0 && e > a && (uint64_t)(o + (e - a)) <= (uint64_t)sc_l_out_0->len, 1)) {
    uint8_t *dst = sc_l_out_0->data + o;
    const uint8_t *src = (const uint8_t *)sc_l_str_0->data + a;
    for (int64_t k = 0, n = e - a; k < n; k++) dst[k] = src[k];
  } else
'''
            loop = hoisted + loop
    check = ''
    if v == 'check':
        check = '''  for (int64_t i = a; i < e; i++) {
    double want = scr_str_code_in_span(sc_l_str_0, (double)i, span);
    double got = scr_bytes_get_inl(sc_l_out_0, (double)(o + (i - a)));
    if (got != (double)(uint8_t)(int64_t)want) { fprintf(stderr, "LAB MISMATCH at %lld\\n", (long long)i); abort(); }
  }
'''
    return head + '''
  if (SCR_STACK_LOW()) { scr_stack_exhausted(); scr_str_release(sc_l_str_0); scr_bytes_release(sc_l_out_0); return 0; }
  double span = scr_str_ascii_span(sc_l_str_0);
  if (__builtin_expect(!(scr_lab_int(sc_l_outOff_0) && scr_lab_int(sc_l_start_0) && scr_lab_int(sc_l_end_0)) || sc_l_str_0 == (ScrStr *)scr_str_absent_sentinel, 0)) { fprintf(stderr, "LAB non-integer call\\n"); abort(); }
  int64_t o = (int64_t)sc_l_outOff_0, a = (int64_t)sc_l_start_0, e = (int64_t)sc_l_end_0, ispan = (int64_t)span;
  (void)ispan;
''' + loop + '\n' + check + '''  double r = sc_l_outOff_0 + (sc_l_end_0 - sc_l_start_0);
  scr_bytes_release(sc_l_out_0);
  scr_str_release(sc_l_str_0);
  return r;
}
'''

def call_args(s, i):
    # the text between the parentheses opening at s[i], split at the top-level commas
    depth, args, last = 0, [], i + 1
    for j in range(i, len(s)):
        c = s[j]
        if c == '(':
            depth += 1
        elif c == ')':
            depth -= 1
            if depth == 0:
                args.append(s[last:j])
                return args, j + 1
        elif c == ',' and depth == 1:
            args.append(s[last:j])
            last = j + 1
    raise SystemExit('unbalanced')

def uncanon(body):
    n = 0
    while True:
        i = body.find('scr_num_canon(')
        if i < 0:
            return body, n
        args, end = call_args(body, i + len('scr_num_canon'))
        body = body[:i] + '(' + args[0] + ')' + body[end:]
        n += 1

done = {'writeAscii': 0, 'writeCanonicalUtf8': 0}
for f in glob.glob(d + '/*.c'):
    s = open(f, encoding='utf-8', errors='surrogateescape').read()
    changed = False
    for name in ('writeAscii', 'writeCanonicalUtf8'):
        m = re.search(r'^double sc_f__x25_(?:_x25_)?m\d+_%s\([^;{]*\) \{' % name, s, re.M)
        if not m:
            continue
        end = s.index('\n}\n', m.start()) + 3
        head, body = m.group(0), s[m.end():end]
        if name == 'writeAscii':
            new = ascii_body(name, head)
        else:
            body, n = uncanon(body)
            sets = body.count('scr_bytes_set_inl(')
            if v != 'v1':
                # the three separator stores: an integer index and a byte constant
                body = re.sub(r'scr_bytes_set_inl\((sc_t\d+), (sc_t\d+), (sc_t\d+)\);', r'if (__builtin_expect(scr_lab_int(\2), 1)) scr_lab_set(\1, (int64_t)\2, (uint8_t)(int64_t)\3); else scr_bytes_set_inl(\1, \2, \3);', body)
            print('writeCanonicalUtf8: canon removed', n, 'byte stores', sets)
            new = head + body
        s = s[:m.start()] + new + s[end:]
        done[name] += 1
        changed = True
    if changed:
        # the prelude goes before the first function definition that was rewritten
        first = min(x.start() for x in (re.search(r'^double sc_f__x25_(?:_x25_)?m\d+_%s\([^;{]*\) \{' % n, s, re.M) for n in done) if x)
        s = s[:first] + PRELUDE + s[first:]
        open(f, 'w', encoding='utf-8', errors='surrogateescape').write(s)
        print('patched', f, v)
print(done)
assert done == {'writeAscii': 1, 'writeCanonicalUtf8': 1}
