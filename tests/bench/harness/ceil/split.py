# split.py <label> <callgrind.out> <iterations>: instructions and calls per iteration, by kind of work, then the dearest functions
import re, sys, collections, json
label, path, n = sys.argv[1], sys.argv[2], int(sys.argv[3])
names = {}
def nm(t):
    m = re.match(r'\((\d+)\)(?: (.*))?$', t)
    if not m: return t
    if m.group(2): names[m.group(1)] = m.group(2)
    return names.get(m.group(1), t)
self_, calls, cur, callee, pend = collections.Counter(), collections.Counter(), None, None, None
edges = collections.Counter()
for l in open(path, errors='replace'):
    if l.startswith('fn='): cur = nm(l[3:].rstrip('\n'))
    elif l.startswith('cfn='): callee = nm(l[4:].rstrip('\n'))
    elif l.startswith('calls='): pend = int(l[6:].split()[0])
    elif l[:1].isdigit() or l[:1] in '+-*':
        q = l.split()
        if len(q) < 2: continue
        if pend is not None:
            calls[callee] += pend
            edges[(cur, callee)] += pend
            pend = None
        else: self_[cur] += int(q[1])
KIND = [('has-own', r'has_own'), ('property write', r'key_set|obj_put|obj_set|props_(set|append)|idx_set'),
        ('property read', r'obj_get|key_get|member_get|this_get|proto_get|props_find|bytes_eq|memcmp|strcmp|idx_get|fn_get'),
        ('call dispatch', r'dyn_invoke|dyn_call|this_push|this_pop|^sc_df[ak]|thunk|construct|new_func'),
        ('cycle collector', r'scr_collect|_visit_fn|_trace|scr_cyc_(on_release|on_dead|pr_)'),
        ('alloc/free/refcount', r'alloc|^free|cfree|malloc|_int_|consolidate|release|retain|gcfree|teardown|phantom|ext_drop'),
        ('box/convert', r'dyn_new_|to_number|to_primitive|truthy|box_get|to_string|strict_eq'),
        ('bytes/strings', r'scr_bytes|scr_str|memcpy|memmove|memset|strlen|utf8'), ('emitted code', r'^sc_')]
kind, ck = collections.Counter(), collections.defaultdict(collections.Counter)
for f, v in self_.items():
    k = next((k for k, r in KIND if re.search(r, f or '')), 'other')
    kind[k] += v
    ck[k][f] += v
total = sum(kind.values())
print('SPLIT %s total Ir/iter %d' % (label, total // n))
for k, v in kind.most_common():
    print('SPLIT %s %-22s %8d Ir/iter %5.1f%% | %s' % (label, k, v // n, 100 * v / total,
          ' '.join('%s=%d' % (f[:44], x // n) for f, x in ck[k].most_common(5))))
for f, c in calls.most_common():
    if c >= n and re.search(r'alloc|free|release|key_set|obj_get|key_get|invoke|construct|new_num|has_own|this_get', f or ''):
        print('CALLS %s %8.1f/iter %s' % (label, c / n, f[:70]))

# property reads by the emitted function that makes them; with an --emit-ir JSON and the source, the function is shown as source text
READ = r'^(scr_dyn_obj_get|scr_dyn_obj_key_get|sc_dyn_key_get|scr_dyn_this_get|scr_dyn_obj_slot_get|proto_key_get|scr_dyn_key_get|sc_dyn_key_get_lit)'
by = collections.defaultdict(collections.Counter)
for (a, b), c in edges.items():
    if (a or '').startswith('sc_') and not (a or '').startswith('sc_dyn') and re.search(READ, b or ''): by[a][b.split("'")[0]] += c
print('SITES %s property reads made directly by emitted functions: %.0f/iter' % (label, sum(sum(v.values()) for v in by.values()) / n))
where = {}
if len(sys.argv) > 5:
    ir = json.load(open(sys.argv[4]))
    lines = open(sys.argv[5], encoding='utf-8').read().split('\n')
    for fn in ir.get('functions', []):
        loc = fn.get('loc') or {}
        where['sc_f_' + fn.get('name', '').replace('%', '_x25_').replace('.', '_')] = loc
for f, v in sorted(by.items(), key=lambda kv: -sum(kv[1].values()))[:18]:
    loc = where.get(f.split("'")[0], {})
    text = ''
    if loc.get('file', '').endswith('index.js') and loc.get('line'):
        start = loc.get('column', loc.get('col', 1))
        text = lines[loc['line'] - 1][max(start - 1, 0):][:170]
    print('SITE %s %6.1f/iter %s %s | %s' % (label, sum(v.values()) / n, f[:36], ' '.join('%s=%.0f' % (k[:22], x / n) for k, x in v.most_common(3)), text or json.dumps(loc)[:120]))
