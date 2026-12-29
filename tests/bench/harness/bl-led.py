# bl-led.py (LAB, backlogcore)
#   one <perf-script.txt> ours|node <frames> <out.json>   one profile: us a frame by category, by app function (self and inclusive), by leaf
#   cg  <callgrind.out> <out-dir>                         call counts and self Ir of every function (all dump files)
#   sum <dir of unzipped artifacts>                       the tables
import collections as C
import glob
import json
import re
import statistics as S
import sys

PERIOD_US = 250.0
OURS = re.compile(r'^sc_(?:f|cr|mc|cm|g)_(.*)$')
MOD = re.compile(r'^(?:_x25_)*_?(m\d+)_(.*)$')
NODE = re.compile(r'^JS:[\^*~+]*(.*?) ((?:file://)?/[^:]+|node:[^:]+):\d+:\d+')
GC_OURS = re.compile(r'scr_collect_cycles|scr_cycle_collect|scr_cyc_pr_|scr_scan_black|_visit_fn|_trace$|^sc_rtrace_|^sc_trace_|scr_mark_gray|scr_cyc_mg_')
GC_NODE = re.compile(r'Scavenge|MarkCompact|CollectGarbage|ConcurrentMarking|Sweeper|MinorMark|MinorGC|MarkingVisitor|Evacuat|Heap::PerformGarbageCollection')
CRYPTO = re.compile(r'x25519|^x4_|^fe_|fe25519|sha1|sha256|sha512|SHA|aes|AES|gcm|GCM|ed25519|hmac|HMAC|^ge_|^sc_reduce|gfmul|ghash|EVP_|curve25519|hkdf|HKDF|ecp_|mbedtls_')
QUIET = re.compile(r'scr_rom_|scr_text_|scr_heap_trim|^mtrim|malloc_trim')


def clean(n):
    n = re.sub(r'(\$\w+)+$', '', n)
    return re.sub(r'(_x25_\w+)+$', '', n)


def ours_name(sym):
    m = OURS.match(sym)
    if not m:
        return None
    mm = MOD.match(m[1])
    return clean(mm[2] if mm else m[1])


def node_name(sym):
    m = NODE.match(sym)
    if not m or m[2].startswith('node:') or re.search(r'/(tsx|esbuild|get-tsconfig)/', m[2]):
        return None
    return m[1].split('.')[-1] or '(anonymous)'


def stacks(path):
    cur = None
    for line in open(path, errors='replace'):
        if line.startswith((' ', '\t')):
            m = re.match(r'\s*[0-9a-f]+\s+(.*) \((.*)\)\s*$', line)
            if m and cur is not None:
                cur.append((re.sub(r'\+0x[0-9a-f]+$', '', m[1]), m[2]))
        elif line.strip():
            cur = []
        elif cur is not None:
            if cur:
                yield cur
            cur = None
    if cur:
        yield cur


def category(stack, node):
    leaf, dso = stack[0]
    names = [x[0] for x in stack]
    if any(QUIET.search(n) for n in names):
        return 'quiet actions'
    if 'kernel' in dso or 'kallsyms' in dso:
        return 'kernel'
    if node:
        if any(GC_NODE.search(n) for n in names):
            return 'collector/GC'
        if any(re.search(r'Maglev|Turbofan|TurboFan|maglev::|compiler::|Sparkplug|BaselineCompiler|Parser|Scanner|BytecodeGenerator', n) for n in names[:12]):
            return 'compile (JIT)'
    elif any(GC_OURS.search(n) for n in names):
        return 'collector/GC'
    if CRYPTO.search(leaf):
        return 'crypto primitives'
    if re.search(r'malloc|^free$|cfree|realloc|calloc|_int_free|unlink_chunk|^scr_cyc_alloc|^scr_.*_free$', leaf):
        return 'alloc/free'
    if not node and re.search(r'retain|release|scr_rc_|_drop_ref|_decref|_incref', leaf):
        return 'retain/release'
    if not node and re.search(r'scr_dyn|dyn_|obj_get|obj_put|key_get|member_get|row_scan', leaf):
        return 'untyped values'
    if re.search(r'memcpy|memmove|memset|memcmp|memchr|strlen|strcmp|utf8|Utf8|String', leaf):
        return 'strings/bytes'
    if (NODE.match(leaf) if node else OURS.match(leaf)):
        return 'app code'
    if not node and re.search(r'promise|coro|resume|await|microtask', leaf):
        return 'promises'
    if node and re.search(r'Builtins|^Builtin:|LazyCompile|Stub:|BytecodeHandler:', leaf):
        return 'engine builtins/bytecode'
    return 'runtime/libc/engine other'


def one(path, kind, frames, out):
    node = kind == 'node'
    name = node_name if node else ours_name
    cat, self_, incl, leaf, thr = C.Counter(), C.Counter(), C.Counter(), C.Counter(), C.Counter()
    n = 0
    for st in stacks(path):
        n += 1
        k = category(st, node)
        cat[k] += 1
        leaf[st[0][0][:100] if 'kernel' not in st[0][1] else 'kernel:' + st[0][0][:80]] += 1
        fs = [f for f in (name(x[0]) for x in st) if f]
        if k not in ('collector/GC', 'quiet actions'):
            self_[fs[0] if fs else '(no app frame)'] += 1
        for f in set(fs):
            incl[f] += 1
    us = PERIOD_US / max(1, frames)
    scale = lambda c, top: {k: round(v * us, 3) for k, v in c.most_common(top)}
    json.dump({'kind': kind, 'samples': n, 'frames': frames, 'total': round(n * us, 2), 'cat': scale(cat, 40), 'self': scale(self_, 600), 'incl': scale(incl, 800), 'leaf': scale(leaf, 300)}, open(out, 'w'))
    print(f'LED {kind}: samples={n} frames={frames} us/frame={n * us:.1f} ' + ' '.join(f'{k}={v * us:.1f}' for k, v in cat.most_common(14)))
    if n == 0 or frames <= 0:
        sys.exit(1)


def cg(path, outdir):
    calls, self_, edges = C.Counter(), C.Counter(), C.Counter()
    total = 0
    for f in sorted(glob.glob(path + '*')):
        names = {}
        cur = callee = None
        after_calls = False

        def res(s):
            m = re.match(r'\((\d+)\)(?: (.*))?$', s)
            if not m:
                return s
            if m[2]:
                names[m[1]] = m[2]
            return names.get(m[1], '?')
        for line in open(f, errors='replace'):
            line = line.rstrip('\n')
            if line.startswith('fn='):
                cur = res(line[3:])
            elif line.startswith('cfn='):
                callee = res(line[4:])
            elif line.startswith(('cfl=', 'cfi=', 'cob=', 'fl=', 'fi=', 'fe=', 'ob=')):
                continue
            elif line.startswith('calls='):
                calls[callee] += int(line[6:].split()[0])
                if callee and callee.startswith('scr_'):
                    edges[(cur, callee)] += int(line[6:].split()[0])
                after_calls = True
            elif line and line[0] in '0123456789+-*':
                if after_calls:
                    after_calls = False
                    continue
                p = line.split()
                if len(p) > 1:
                    self_[cur] += int(p[1])
                    total += int(p[1])
    rows = sorted(((calls[k], self_[k], k) for k in set(calls) | set(self_)), reverse=True)
    json.dump({'total_ir': total, 'rows': rows, 'edges': [[v, a, b] for (a, b), v in edges.most_common(6000)]}, open(outdir + '/cg.json', 'w'))
    print(f'CG total Ir={total} functions={len(rows)} calls={sum(calls.values())}')
    if not total:
        sys.exit(1)


def med(a):
    a = [x for x in a if x is not None and x == x]
    return S.median(a) if a else float('nan')


def summary(d):
    F = []
    for f in glob.glob(d + '/**/result.txt', recursive=True):
        for line in open(f, errors='replace'):
            if line.startswith('F {'):
                F.append(json.loads(line[2:]))
    print('== CPU, us a frame (client process, all threads; median of reps)')
    print('backlog arm | ok/n | frames 20-90% | all frames | by tick counters | tail ms after last frame | frames/s | core | server core | peak MB | rss start>done MB')
    for W in sorted({r['backlog'] for r in F if r['arm'] not in ('ours-cg', 'node-cov')}):
        for a in sorted({r['arm'] for r in F if r['backlog'] == W and r['arm'] not in ('ours-cg', 'node-cov')}):
            v = [r for r in F if r['backlog'] == W and r['arm'] == a]
            o = [r for r in v if r['ok']]
            m = lambda k: med([r.get(k) for r in o])
            print(f"{W} {a} | {len(o)}/{len(v)} | {m('usMid'):.1f} | {m('usAll'):.1f} | {m('usMidTick'):.1f} | {m('tailMs'):.0f} | {m('perS'):.0f} | {m('core'):.2f} | {m('srvCore') / 1:.2f} | {m('hwm') / 1024:.0f} | {m('rssStart') / 1024:.0f}>{m('rssDone') / 1024:.0f}")
        for x, y in (('ours', 'node'), ('ours2', 'ours'), ('ours-a', 'ours')):
            key = lambda a: {r['rep']: r for r in F if r['backlog'] == W and r['arm'] == a and r['ok']}
            p, q = key(x), key(y)
            for k in ('usMid', 'usAll'):
                rs = sorted(p[i][k] / q[i][k] for i in p if i in q)
                if rs:
                    print(f'   PAIRED {W} {x}/{y} {k}: median {med(rs):.3f} [{rs[0]:.3f}, {rs[-1]:.3f}] n={len(rs)}')
    for r in F:
        if r.get('gc'):
            g = r['gc']
            print(f"GC {r['arm']} rep={r['rep']} backlog={r['backlog']}: {g['ms']:.0f} ms in {g['scav']} scavenges + {g['major']} major, {g['ms'] / r['n'] * 1000:.1f} us a frame; last {g['last']}")
    print('\n== stanzas the server received from the client during the flood, per frame pushed')
    for r in F:
        if r.get('stanzas') and r['rep'] == 1 or r['arm'] in ('ours-cg', 'node-cov'):
            print(r['arm'], r['backlog'], r['rep'], f"ok={r['ok']} rx={r['rx']} pushed={r['pushed']}", {k: round(v / r['n'], 4) for k, v in (r.get('stanzas') or {}).items()}, 'after-last:', r.get('tailStanzas'))
    counts(d, F)
    ledger(d)


def counts(d, F):
    cgs, covs = glob.glob(d + '/**/cg.json', recursive=True), glob.glob(d + '/**/cov.json', recursive=True)
    if not cgs or not covs:
        return
    n = {r['arm']: r['n'] for r in F if r['arm'] in ('ours-cg', 'node-cov')}
    ours, node = C.Counter(), C.Counter()
    where = {}
    for calls, ir, name in json.load(open(cgs[0]))['rows']:
        f = ours_name(name)
        if f:
            ours[f] += calls / n['ours-cg']
    for count, fn, url in json.load(open(covs[0])):
        if fn:
            node[fn.split('.')[-1]] += count / n['node-cov']
            where.setdefault(fn.split('.')[-1], url)
    print('\n== calls a frame by function NAME (ours: callgrind; Node: V8 precise coverage); names in both, >= 0.2 a frame in either')
    both = sorted(set(ours) & set(node), key=lambda k: -max(ours[k], node[k]))
    for k in both:
        if max(ours[k], node[k]) >= 0.2:
            print(f'{k} | ours {ours[k]:.3f} | node {node[k]:.3f} | {where.get(k, "")}')
    print('-- only in Node, >= 0.5 a frame:', [(k, round(v, 2), where.get(k)) for k, v in node.most_common() if k not in ours and v >= 0.5][:60])
    print('-- only in ours, >= 0.5 a frame:', [(k, round(v, 2)) for k, v in ours.most_common() if k not in node and v >= 0.5][:60])


def ledger(d):
    L = C.defaultdict(list)
    for f in glob.glob(d + '/**/led-*.json', recursive=True):
        L[re.search(r'led-(.*)\.json', f)[1]].append(json.load(open(f)))
    if not L:
        return
    mean = lambda a, part, k: sum(x[part].get(k, 0) for x in L[a]) / len(L[a])
    arms = sorted(L)
    print('\n== perf: us a frame (mean of reps)')
    for a in arms:
        print(a, 'reps', len(L[a]), 'total per rep', [x['total'] for x in L[a]])
    for part, top in (('cat', 30), ('self', 60), ('incl', 90), ('leaf', 70)):
        keys = {k for a in arms for x in L[a] for k in x[part]}
        print(f'\n-- {part}: ' + ' | '.join(arms))
        rank = sorted(keys, key=lambda k: -max(mean(a, part, k) for a in arms))[:top]
        for k in rank:
            print(f'{k} | ' + ' | '.join(f'{mean(a, part, k):.2f}' for a in arms))
    if 'ours-perf' in L and 'node-perf' in L:
        for part in ('self', 'incl'):
            keys = {k for x in L['ours-perf'] for k in x[part]}
            diff = sorted(((mean('ours-perf', part, k) - mean('node-perf', part, k), k) for k in keys), reverse=True)[:45]
            print(f'\n-- {part}: ours above Node, us a frame (ours | node | diff)')
            for v, k in diff:
                print(f"{k} | {mean('ours-perf', part, k):.2f} | {mean('node-perf', part, k):.2f} | {v:.2f}")


if __name__ == '__main__':
    mode = sys.argv[1]
    if mode == 'one':
        one(sys.argv[2], sys.argv[3], int(sys.argv[4]), sys.argv[5])
    elif mode == 'cg':
        cg(sys.argv[2], sys.argv[3])
    else:
        summary(sys.argv[2])
