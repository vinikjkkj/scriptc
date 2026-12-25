# lab/mysqlgap: perf script (--show-mmap-events -F pid,tid,time,ip,sym,dso, callchains) on stdin; argv: pmon.json, binary, out.tsv.
# For a build of lab/mysqlgap-lines with debug line tables: names the TypeScript/JavaScript site (innermost source frame) of every sample of the lane,
# per phase and by kind of runtime work. In that build a #line number is (source byte offset * 1000).
import sys, re, json, collections, subprocess, shutil, glob, os, bisect
pm = json.load(open(sys.argv[1])); binp = sys.argv[2]
t0 = pm['t0_ms'] / 1000.0
wins, op = [], None
for m in pm['marks']:
    g = re.search(r'\[phase-(begin|end)\] (\S+)', m['line'])
    if not g: continue
    t = t0 + m['t_ms'] / 1000.0
    if g.group(1) == 'begin':
        if not wins: wins.append(('startup', 0.0, t))
        op = (g.group(2), t)
    elif op: wins.append((op[0], op[1], t)); op = None
PH = ['startup', 'send_1to1', 'recv_1to1', 'send_group', 'recv_group', 'other']
def kind(s, d):
    if d.startswith('[') or 'vmlinux' in d: return 'kernel'
    if re.search(r'x4_|feMul|feSqr|feAdd|feSub|feNeg|fe_|sha1|sha256|sha512|aes|gcm|ghash|hmac|x25519|ed25519|curve|cipher|hkdf|_ladder', s): return 'crypto'
    if re.search(r'mem(cpy|move|set)', s): return 'memcpy'
    if re.search(r'^(__libc_)?(malloc|free|calloc|realloc|cfree)|_int_malloc|_int_free|malloc_consolidate|unlink_chunk|tcache|sysmalloc|_int_realloc|_int_memalign|checked_request', s): return 'malloc'
    if re.search(r'scr_cyc_alloc|scr_cyc_free|scr_cyc_on_release|scr_cyc_pr_|scr_cyc_ar', s): return 'arena'
    if re.search(r'scr_cyc_|_trace(_v)?$|_visit|scr_collect|mark_gray|scan_black|collect_white|scr_dyn_trace', s): return 'collector'
    if re.search(r'_release|_retain|_free_dead|_dtor|_drop$|scr_rc_|weak', s): return 'refcount'
    if re.search(r'scr_dyn_(new|from|box)|scr_smallint|scr_td|sc_td_|sc_dc_|sc_dfk|sc_dfa|scr_rec_view|scr_box|scr_union', s): return 'dyn-box'
    if re.search(r'obj_get|key_get|objinst|scr_cm_|dynSet|key_set|obj_set|obj_put|dm_hash|idx_get|bufnum|own_shadows|scr_dyn_obj|dyn_key|scr_ord', s): return 'dyn-prop'
    if re.search(r'scr_dyn|dyn_kind|dyn_plain|dyn_objproto|proto_', s): return 'dyn-op'
    if re.search(r'scr_str|strlen|strcmp|strncmp|memcmp|memchr|f64_to|utf8|lre_|scr_jb|scr_num|strchr|strnlen|strtod', s): return 'strings'
    if re.search(r'scr_map|scr_set|scr_arr', s): return 'containers'
    if re.search(r'^sc_', s): return 'emitted'
    return 'other'
K = ['dyn-prop', 'dyn-op', 'dyn-box', 'refcount', 'malloc', 'arena', 'strings', 'containers', 'emitted', 'collector', 'crypto', 'kernel', 'memcpy', 'other']
hdr = re.compile(r'^\s*(\d+)/(\d+)\s+([\d.]+):\s*(.*)$')
frm = re.compile(r'^\s*([0-9a-f]+)\s+(.*?)\s+\((.*)\)\s*$')
mmap = re.compile(r'PERF_RECORD_MMAP2 (-?\d+)/(-?\d+): \[(0x[0-9a-f]+|0)\((0x[0-9a-f]+)\) @ (0x[0-9a-f]+|0)\b.*?: (\S+) (.*)$')
name = os.path.basename(binp)
samples, maps, cur = [], [], None
for line in sys.stdin:
    if 'PERF_RECORD_MMAP' in line:
        g = mmap.search(line)
        if g and 'x' in g.group(6) and g.group(7).rstrip().endswith((name, '/prog')):
            maps.append((int(g.group(1)), int(g.group(3), 16), int(g.group(4), 16), int(g.group(5), 16)))
        continue
    h = hdr.match(line)
    if h:
        cur = [int(h.group(1)), int(h.group(2)), float(h.group(3)), []]; samples.append(cur)
        f = frm.match(h.group(4)) if h.group(4) else None
        if f: cur[3].append((int(f.group(1), 16), f.group(2), f.group(3)))
        continue
    f = frm.match(line)
    if f and cur is not None and len(cur[3]) < 64: cur[3].append((int(f.group(1), 16), f.group(2), f.group(3)))
cnt = collections.Counter(s[0] for s in samples if s[3])
lane = min(cnt)
segs = []
for l in subprocess.run(['readelf', '-lW', binp], capture_output=True, text=True).stdout.split('\n'):
    p = l.split()
    if p and p[0] == 'LOAD': segs.append((int(p[1], 16), int(p[2], 16), int(p[4], 16)))  # offset, vaddr, filesz
lm = [m for m in maps if m[0] == lane] or maps
def vaddr(ip):
    for _, start, ln, pgoff in lm:
        if start <= ip < start + ln:
            off = ip - start + pgoff
            for o, v, sz in segs:
                if o <= off < o + sz: return off - o + v
    return None
want = set()
for pid, tid, t, ch in samples:
    if pid != lane or tid != pid: continue
    for i, (ip, s, d) in enumerate(ch):
        v = vaddr(ip - (1 if i else 0))
        if v is not None: want.add(v)
tool = shutil.which('llvm-symbolizer') or (sorted(glob.glob('/usr/lib/llvm-*/bin/llvm-symbolizer')) or [None])[-1]
want = sorted(want)
res = {}
if tool:
    out = subprocess.run([tool, '--obj=' + binp, '--inlines'], input=''.join(f'0x{v:x}\n' for v in want), capture_output=True, text=True).stdout
    for v, block in zip(want, out.split('\n\n')):
        ls = block.strip().split('\n'); res[v] = [(ls[i], ls[i + 1]) for i in range(0, len(ls) - 1, 2)]
else:
    out = subprocess.run(['addr2line', '-f', '-i', '-a', '-e', binp], input=''.join(f'0x{v:x}\n' for v in want), capture_output=True, text=True).stdout.split('\n')
    v, i = None, 0
    while i < len(out):
        if out[i].startswith('0x'): v = int(out[i], 16); res[v] = []; i += 1
        elif i + 1 < len(out) and v is not None: res[v].append((out[i], out[i + 1])); i += 2
        else: i += 1
src = {}
def srcline(path, offk):
    if path not in src:
        try: tx = open(path, encoding='utf-8', errors='replace', newline='').read()
        except OSError: tx = None
        src[path] = (tx, [0] + [m.end() for m in re.finditer('\n', tx)] if tx else None)
    tx, ls = src[path]
    if tx is None: return None, ''
    off = offk // 1000
    n = bisect.bisect_right(ls, off)
    # a statement's start offset sits before its leading trivia at most; show the first non-blank line from there
    end = ls[n] if n < len(ls) else len(tx)
    return n, tx[ls[n - 1]:end].strip()[:150]
SRC = re.compile(r'\.(ts|tsx|mts|cts|js|mjs|cjs):(\d+)(:\d+)?$')
def pkg(p):
    if '/node_modules/' in p:
        r = p.rsplit('/node_modules/', 1)[1].split('/')
        n = r[0] + ('/' + r[1] if r[0].startswith('@') else '')
        return n
    if 'store-mysql' in p: return '@zapo-js/store-mysql'
    if '/fake-server/' in p: return 'bench/fake-server'
    if '/packages/' in p and '/tree/' in p: return 'zapo tree ' + p.split('/packages/')[1].split('/')[0]
    if 'zapo' in p: return 'zapo-js'
    return 'other'
site = collections.defaultdict(lambda: collections.defaultdict(collections.Counter))  # ph -> (path, offk) -> kind
leaves = collections.defaultdict(collections.Counter); fnof = {}
pk = collections.defaultdict(collections.Counter); total = collections.Counter(); unmapped = 0
for pid, tid, t, ch in samples:
    if pid != lane or tid != pid or not ch: continue
    ph = 'other'
    for n, a, b in wins:
        if a <= t < b: ph = n; break
    k = kind(ch[0][1], ch[0][2]); total[ph] += 1
    found = None
    for i, (ip, s, d) in enumerate(ch):
        v = vaddr(ip - (1 if i else 0))
        for fn, loc in res.get(v, []):
            g = SRC.search(loc)
            if g:
                path = loc[:loc.rfind(':', 0, len(loc) - len(g.group(3) or ''))] if g.group(3) else loc.rsplit(':', 1)[0]
                found = (path, int(g.group(2))); fnof[found] = s if s.startswith('sc_') else fn
                break
        if found: break
    if not found:
        unmapped += 1; pk[('(no source frame)', k)][ph] += 1; continue
    site[ph][found][k] += 1; leaves[found][ch[0][1][:40]] += 1; pk[(pkg(found[0]), k)][ph] += 1
print(f'lane={lane} samples={sum(total.values())} (1 sample = 0.5 ms) unmapped={unmapped} addresses={len(want)} resolved={len(res)} maps={len(lm)} tool={tool or "addr2line"}')
print('SAMPLES per phase: ' + ' '.join(f'{p}={total[p]}' for p in PH))
pks = collections.Counter()
for (n, k), c in pk.items(): pks[n] += sum(c.values())
print('-- package x kind, samples: package | kind | ' + ' | '.join(PH))
for n, _ in pks.most_common(12):
    for k in K:
        c = pk.get((n, k))
        if c and sum(c.values()) >= 100: print(f'   {n} | {k} | ' + ' | '.join(str(c[p]) for p in PH))
    print(f'   {n} | ALL | ' + ' | '.join(str(sum(pk[(n, k)][p] for k in K if (n, k) in pk)) for p in PH))
DYN = ('dyn-prop', 'dyn-op', 'dyn-box')
with open(sys.argv[3], 'w') as o:
    o.write('phase\tpackage\tfile\tline\tfunction\t' + '\t'.join(K) + '\ttext\n')
    for p in PH:
        for key, c in site[p].items():
            n, tx = srcline(*key)
            o.write('\t'.join([p, pkg(key[0]), key[0], str(n or key[1] // 1000), fnof.get(key, '')] + [str(c[k]) for k in K] + [tx]) + '\n')
def short(p): return re.sub(r'^.*/node_modules/', '', re.sub(r'^.*/(tree|provenance)/', '', p))
for p in ['send_group', 'send_1to1', 'recv_1to1']:
    # rank by the traffic a typed site could remove: dyn lookups, ops and boxing, plus the refcount traffic at the same site
    rows = sorted(site[p].items(), key=lambda kv: -sum(kv[1][k] for k in DYN + ('refcount',)))
    print(f'-- {p}: sites by dyn+refcount samples: rank | dyn | refcount | alloc(malloc+arena) | all | package | file:line | source | top leaves')
    for i, (key, c) in enumerate(rows[:(90 if p != 'recv_1to1' else 30)]):
        n, tx = srcline(*key)
        print(f'   {i+1} | {sum(c[k] for k in DYN)} | {c["refcount"]} | {c["malloc"]+c["arena"]} | {sum(c.values())} | {pkg(key[0])} | {short(key[0])}:{n or key[1]//1000} | {tx[:110]} | ' + ', '.join(f'{a} {b}' for a, b in leaves[key].most_common(3)))
