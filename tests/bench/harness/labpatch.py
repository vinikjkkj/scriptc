# LAB (viewlayout): the hand edit. labpatch.py <build-dir> <expected functions patched>: enters lab_dec_num before the first load of the decoder loop.
import glob, re, sys
d, want = sys.argv[1], int(sys.argv[2])
done = 0
for f in glob.glob(d + '/**/*.ll', recursive=True):
    s = open(f, encoding='utf-8', errors='surrogateescape').read()
    m = re.search(r'^define internal ptr @sc_f__x25__x25_(m\d+)_Decoder__x23_decodeUnsingedNumber\$b\(ptr (%\S+), ptr (%\S+), ptr (%\S+)\).*\n', s, re.M)
    if not m:
        continue
    mod, this, number, chunk = m[1], m[2].rstrip(','), m[3].rstrip(','), m[4]
    end = s.index('\n}\n', m.end())
    body = s[m.end():end]
    at = re.search(r'^  %t0 = load ptr, ptr %sc_l_this_0.*$', body, re.M)
    assert at, 'no first load'
    call = (f'  %lab_f = getelementptr inbounds %sc_o__x25_{mod}_Decoder, ptr {this}, i64 0, i32 2\n'
            f'  %lab_a = load ptr, ptr @sc_g_{mod}_ASCII\n'
            f'  %lab_r = call ptr @lab_dec_num(ptr %lab_f, ptr {number}, ptr {chunk}, ptr %lab_a)\n'
            '  %lab_h = icmp ne ptr %lab_r, null\n'
            '  br i1 %lab_h, label %lab.ret, label %lab.cont\n'
            'lab.ret:\n  ret ptr %lab_r\nlab.cont:\n')
    body = body[:at.start()] + call + body[at.start():]
    s = s[:m.end()] + body + s[end:] + '\ndeclare ptr @lab_dec_num(ptr, ptr, ptr, ptr)\n'
    open(f, 'w', encoding='utf-8', errors='surrogateescape').write(s)
    print(f'PATCHED {f} module {mod}')
    done += 1
print(f'PATCHED functions={done}')
assert done == want, 'unexpected count'
