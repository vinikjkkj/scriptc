# cgsum.py CG_100 CG_200 OUT: self Ir and calls per function, as the marginal per group message between the two callgrind runs.
import sys, collections

def read(path):
    self_ir, calls = collections.Counter(), collections.Counter()
    fn = callee = None
    skip = False
    for line in open(path, errors='replace'):
        if line.startswith('fn='):
            fn = line[3:].rstrip('\n'); continue
        if line.startswith('cfn='):
            callee = line[4:].rstrip('\n'); continue
        if line.startswith('calls='):
            calls[callee] += int(line[6:].split()[0]); skip = True; continue
        if line[:1].isdigit():
            if skip:  # the inclusive cost of the call above, not fn's own
                skip = False; continue
            p = line.split()
            if len(p) > 1:
                self_ir[fn] += int(p[1])
    return self_ir, calls

a, ac = read(sys.argv[1])
b, bc = read(sys.argv[2])
n = 100
rows = sorted(((b[f] - a[f]) / n, (bc[f] - ac[f]) / n, f) for f in set(a) | set(b) | set(bc))[::-1]
with open(sys.argv[3], 'w') as out:
    for ir, c, f in rows:
        out.write(f'{ir:.0f}\t{c:.1f}\t{f}\n')
print(f'IRTOTAL per_message={(sum(b.values()) - sum(a.values())) / n:.0f} functions={len(rows)}')
for ir, c, f in rows:
    if f in ('scr_cyc_alloc_k', 'scr_str_intern_get', 'scr_arr_get_ref', 'scr_str_index_of', 'scr_str_utf16_len', 'scr_map_find'):
        print(f'IRFN {f} self_per_msg={ir:.0f} calls_per_msg={c:.1f} self_per_call={ir / c if c else 0:.1f}')
