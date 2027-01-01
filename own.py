# own.py <perf script>: each sample to (nearest emitted function on the stack, kind of the leaf symbol); also calls nothing else.
import sys, re, collections
KINDS = [('keyed read', r'obj_get|key_get|member|keyed|proto|resolve|dyn_get|memcmp|key_hash|scr_dyn_has'),
         ('keyed write', r'key_set|obj_set|obj_put|obj_append|_store'),
         ('dispatch', r'invoke|dyn_call|fn_call|closure|tramp|this_'),
         ('alloc/free', r'malloc|free|alloc|release|retain|new_obj|new_num|new_arr|_destroy|scr_cyc|memset'),
         ('type check', r'dyncheck|expect|kind|typeof|to_num|to_bool|truthy'),
         ('bytes', r'bytes|memcpy|memmove|subarray|buf')]
def kind(s):
    if s.startswith('sc_'): return 'own code'
    for k, p in KINDS:
        if re.search(p, s, re.I): return k
    return 'other'
CLS = re.compile(r'Writer__|Reader__|_m0_(Op|State|Writer|Reader|writeVarint|writeByte|writeBytes|noop)$')
cl = collections.Counter(); tot = 0; tab = collections.Counter(); leaf = collections.Counter(); stack = []
def flush():
    global tot, stack
    if stack:
        tot += 1
        own = next((s for s in stack if s.startswith('sc_') and not s.startswith('sc_dyn_')), '(none)')
        if CLS.search(own): cl[stack[0]] += 1
        tab[(own, kind(stack[0]))] += 1; leaf[(kind(stack[0]), stack[0])] += 1
    stack = []
for line in open(sys.argv[1], errors='replace'):
    if not line.strip(): flush()
    elif line[0] in ' \t':
        p = line.split()
        if len(p) > 1: stack.append(p[1].split('+')[0])
flush()
by = collections.Counter(); kd = collections.Counter()
for (o, k), n in tab.items(): by[o] += n; kd[k] += n
print('OWN samples', tot)
for k, n in kd.most_common(): print(f'OWNKIND {100*n/tot:5.1f}% {k}')
for o, n in by.most_common(45):
    print(f'OWNFN {100*n/tot:5.1f}% {o} | ' + ', '.join(f'{k}={100*tab[(o,k)]/tot:.1f}' for k in kd if tab[(o, k)] * 200 > tot))
for (k, s), n in leaf.most_common(50): print(f'OWNLEAF {100*n/tot:5.1f}% {k} {s}')
ck = collections.Counter()
for sym, n in cl.items(): ck[kind(sym)] += n
print(f'OWNCLASS all {100*sum(cl.values())/tot:.1f}% of samples are inside the four classes and their writers')
for k, n in ck.most_common(): print(f'OWNCLASS kind {100*n/tot:5.1f}% {k}')
for sym, n in cl.most_common(45): print(f'OWNCLASS leaf {100*n/tot:5.1f}% {sym}')
