# Where the order file's top tier landed in a linked binary. Reads only: nm, readelf, order.txt. Usage: orderspread.py BIN ORDER
import re, subprocess, sys
from collections import defaultdict

exe, order_path = sys.argv[1], sys.argv[2]
def run(*a):
    return subprocess.run(a, capture_output=True, text=True, check=True).stdout

tiers, cur = [], None
for line in open(order_path):
    line = line.strip()
    if line.startswith('# tier:'):
        cur = []
        tiers.append((line, cur))
    elif line and not line.startswith('#') and cur is not None:
        cur.append(line)
tier_of = {}
for i, (_, names) in enumerate(tiers):
    for n in names:
        tier_of.setdefault(n, i)
rank = {}
for _, names in tiers:
    for n in names:
        rank.setdefault(n, len(rank))

print('HEAD', ' | '.join(f'{h} = {len(n)} names' for h, n in tiers))
comment = run('readelf', '-p', '.comment', exe)
print('COMMENT', ' ; '.join(sorted(set(re.sub(r'^\s*\[\s*[0-9a-f]+\]\s*', '', l) for l in comment.splitlines() if '[' in l))))
secs = []
for l in run('readelf', '-SW', exe).splitlines():
    m = re.match(r'\s*\[\s*\d+\]\s+(\S+)\s+\S+\s+([0-9a-f]+)\s+[0-9a-f]+\s+([0-9a-f]+)\s+\S+\s+([A-Z]*)', l)
    if m and 'X' in m.group(4):
        secs.append((m.group(1), int(m.group(2), 16), int(m.group(3), 16)))
print('EXEC-SECTIONS', ' '.join(f'{n}@{a:x}+{s // 1024}KiB' for n, a, s in secs))
def section(a):
    return next((n for n, b, s in secs if b <= a < b + s), '?')

# local symbols follow their source file's FILE entry in .symtab
filesyms, f, intab = {}, None, False
for l in run('readelf', '-sW', exe).splitlines():
    if l.startswith('Symbol table'):
        intab = '.symtab' in l
        continue
    p = l.split()
    if not intab or len(p) < 7 or not p[0].endswith(':'):
        continue
    if p[3] == 'FILE':
        f = p[7] if len(p) > 7 else None
    elif p[3] == 'FUNC' and p[4] == 'LOCAL' and len(p) > 7:
        filesyms[(int(p[1], 16), p[7])] = f or '(no FILE)'

syms = []
for l in run('nm', '-S', '-n', '--defined-only', exe).splitlines():
    p = l.split()
    if len(p) == 4 and p[2] in 'tTwW':
        syms.append((int(p[0], 16), int(p[1], 16), p[2], p[3]))
    elif len(p) == 3 and p[1] in 'tTwW':
        syms.append((int(p[0], 16), 0, p[1], p[2]))
byname = defaultdict(list)
for s in syms:
    byname[s[3]].append(s)

def kib(n):
    return f'{n / 1024:.1f}'
for i, (h, names) in enumerate(tiers):
    found = [n for n in names if n in byname]
    missing = [n for n in names if n not in byname]
    dup = [n for n in found if len(byname[n]) > 1]
    print(f'TIER{i} names={len(names)} found={len(found)} missing={len(missing)} KiB={kib(sum(s[1] for n in found for s in byname[n]))} '
          f'dup-names={len(dup)} dup-extra-KiB={kib(sum(s[1] for n in dup for s in byname[n][1:]))}')
    base = lambda n: re.sub(r'(\.(llvm|cold|part|constprop|isra|lto_priv|specialized|resume|cleanup|destroy)(\.\d+)?)+$', '', n)
    bases = defaultdict(int)
    for n in byname:
        if n != base(n):
            bases[base(n)] += 1
    print(f'  missing: with-a-suffixed-form={sum(1 for n in missing if base(n) in bases or base(n) in byname)} examples={missing[:8]}')
    print(f'  suffixed binary names whose base is in this tier: {sum(c for b, c in bases.items() if tier_of.get(b) == i)}')

# runs of listed symbols (any tier) with gaps up to 4 KiB
listed = [s for s in syms if s[3] in tier_of]
runs = []
for s in listed:
    if runs and s[0] - runs[-1]['hi'] <= 4096:
        r = runs[-1]
    else:
        r = {'lo': s[0], 'hi': s[0], 'b': defaultdict(int), 'n': 0}
        runs.append(r)
    r['hi'] = max(r['hi'], s[0] + s[1])
    r['b'][tier_of[s[3]]] += s[1]
    r['n'] += 1
lead = max(runs, key=lambda r: sum(r['b'].values()))
text0 = next(a for n, a, s in secs if n == '.text')
print(f'RUNS total={len(runs)} text-start={text0:x}')
for r in sorted(runs, key=lambda r: -sum(r['b'].values()))[:8]:
    print(f"  run {r['lo']:x}-{r['hi']:x} span-KiB={kib(r['hi'] - r['lo'])} syms={r['n']} " + ' '.join(f"t{t}-KiB={kib(b)}" for t, b in sorted(r['b'].items())))
top = [s for s in listed if tier_of[s[3]] == 0]
inlead = [s for s in top if lead['lo'] <= s[0] < lead['hi']]
out = [s for s in top if not (lead['lo'] <= s[0] < lead['hi'])]
print(f'LEADING {lead["lo"]:x}-{lead["hi"]:x} top-in KiB={kib(sum(s[1] for s in inlead))} n={len(inlead)} | top-out KiB={kib(sum(s[1] for s in out))} n={len(out)}')

# order kept: how far the addresses of listed symbols follow the file
inv = 0
seq = [rank[s[3]] for s in listed if lead['lo'] <= s[0] < lead['hi']]
for a, b in zip(seq, seq[1:]):
    inv += b < a
print(f'ORDER-KEPT in the leading run: {len(seq)} listed symbols, {inv} steps go backwards in the file')

def family(n):
    for pat, lab in ((r'^scr_', 'runtime scr_*'), (r'^(sc_|scx_|sf_|sg_|sm_|sl_|__sc)', 'emitted sc_*'), (r'^(js_|JS_|__JS|lre_|cr_|unicode_|bf_|dtoa|u32toa|i64toa)', 'quickjs/lre'),
                     (r'^(mbedtls|psa_)', 'mbedtls'), (r'^(BN_|EVP_|EC_|OPENSSL|CRYPTO_|SHA|AES|RSA_|HMAC|ossl_)', 'openssl'), (r'^sqlite3', 'sqlite'),
                     (r'^(inflate|deflate|adler32|crc32|_tr_|zlib)', 'zlib'), (r'^(uv_|uv__)', 'libuv'), (r'^ZSTD|^HUF_|^FSE_', 'zstd'), (r'^(_start|_init|_fini|deregister|register_tm|__do_|frame_dummy|__libc)', 'crt')):
        if re.match(pat, n):
            return lab
    return 'other'
def table(label, key, rows, top_n):
    acc = defaultdict(lambda: [0, 0, []])
    for s in rows:
        e = acc[key(s)]
        e[0] += s[1]
        e[1] += 1
        e[2].append(s)
    for k, (b, n, ss) in sorted(acc.items(), key=lambda kv: -kv[1][0])[:top_n]:
        ex = ', '.join(x[3] for x in sorted(ss, key=lambda x: -x[1])[:3])
        print(f'  {label} {k}: KiB={kib(b)} n={n} e.g. {ex[:200]}')
print('OUTSIDERS')
table('family', lambda s: family(s[3]), out, 12)
table('binding', lambda s: 'local' if s[2].islower() else ('weak' if s[2] in 'wW' else 'global'), out, 3)
table('section', lambda s: section(s[0]), out, 6)
table('file-of-local', lambda s: filesyms.get((s[0], s[3]), '(global)'), out, 15)
table('dup-name', lambda s: 'name defined more than once' if len(byname[s[3]]) > 1 else 'unique name', out, 2)
table('where', lambda s: 'below the leading run' if s[0] < lead['lo'] else 'above it', out, 2)
print('  largest: ' + ', '.join(f'{s[3]}@{s[0]:x} {s[1]}B' for s in sorted(out, key=lambda s: -s[1])[:25]))

def windows(rows, w):
    got = set()
    for a, size, *_ in rows:
        got.update(range(a // w, (a + max(size, 1) - 1) // w + 1))
    return got
for label, rows in (('top', top), ('all-listed', listed)):
    for w in (4096, 65536):
        now = len(windows(rows, w)) * w
        inside = [s for s in rows if lead['lo'] <= s[0] < lead['hi']]
        outs = [s for s in rows if not (lead['lo'] <= s[0] < lead['hi'])]
        inw = windows(inside, w)
        only_out = len(windows(outs, w) - inw) * w
        packed_out = -(-sum(s[1] for s in outs) // w) * w
        print(f'WINDOWS {label} w={w // 1024}KiB now-KiB={now // 1024} code-KiB={sum(s[1] for s in rows) // 1024} outsiders-only-KiB={only_out // 1024} '
              f'outsiders-packed-KiB={packed_out // 1024} bound-saved-KiB={(only_out - packed_out) // 1024}')
