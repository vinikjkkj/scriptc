# LAB: mech.py <heapsite.py output> <label>: the live heap at its peak by mechanism and by the store on the stack.
import collections, re, sys
total = 0
mech = collections.Counter(); blocks = collections.Counter(); store = collections.Counter(); cross = collections.Counter(); top = collections.defaultdict(collections.Counter)
def kind(typ, chain):
    first = chain.split(' < ')[0]
    if 'heapsite' in chain or 'hs_plant' in typ + chain: return 'planted control'
    if 'sc_td_' in chain: return 'untyped copy of typed data (sc_td_)'
    if 'sc_dc_' in chain or 'sc_da_' in chain: return 'typed copy of untyped data (sc_dc_)'
    if 'union' in typ: return 'union boxes'
    if 'bytes' in typ: return 'byte arrays and views (header + data)'
    if 'dyn_obj' in typ: return 'untyped object tables'
    if 'dyn_arr' in typ: return 'untyped array buffers'
    if re.search(r'scr_(map|set)_|weak', typ): return 'Map/Set and weak tables'
    if 'coro' in typ: return 'coroutine frames'
    if 'promise' in typ: return 'promises and reactions'
    if 'str' in typ: return 'strings'
    if 'closure' in typ: return 'closures'
    if 'box_new' in typ: return 'capture boxes'
    if 'dyn_new' in typ or 'dyn_alloc' in typ: return 'untyped value nodes'
    if 'arr_' in typ: return 'typed array headers and items'
    if 'keyobj' in typ: return 'crypto key objects'
    if 'cyc_alloc' in typ or re.search(r'rnew|_new_|record', first + typ): return 'records and instances'
    if 'sqlite3' in typ: return 'SQLite'
    if typ == 'direct' and first.startswith('(runtime only'): return 'runtime tables'
    return 'other'
for l in open(sys.argv[1]):
    if l.startswith('live heap at its peak'):
        total = int(re.search(r': (\d+);', l)[1])
    if not l.startswith('ROW|'): continue
    _, b, n, typ, chain = l.rstrip('\n').split('|', 4)
    b, n = int(b), int(n)
    k = kind(typ, chain)
    mech[k] += b; blocks[k] += n
    m = re.search(r'_(Fake[A-Za-z]+)', chain) or re.search(r'_(Wa[A-Za-z]*Store)', chain) or re.search(r'_(Wa[A-Za-z]*(?:Memory|Mysql|Redis)[A-Za-z]*)', chain) or re.search(r'_([A-Z][A-Za-z]*Store)', chain)
    s = ('in-process fake peer' if m and m[1].startswith('Fake') else m[1] if m else 'no store on the stack')
    store[s] += b; cross[(s, k)] += b
    top[k][typ + ' :: ' + ' < '.join(chain.split(' < ')[:3])] += b
lab = sys.argv[2]
print(f'MECH {lab} total={total} rows={sum(mech.values())} not_attributed={total - sum(mech.values())}')
for k, b in mech.most_common(): print(f'MECH {lab} | {k} | {b} | {blocks[k]}')
for s, b in store.most_common(14):
    print(f'STORE {lab} | {s} | {b} | ' + ', '.join(f'{k}={v}' for (s2, k), v in cross.most_common() if s2 == s and v > b // 12))
for k, _ in mech.most_common(9):
    for who, b in top[k].most_common(6): print(f'TOP {lab} | {k} | {b} | {who[:260]}')
