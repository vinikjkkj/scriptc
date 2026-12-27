"""datasec.py <bin> [run] (LAB): what sits in the writable and relocated segments of a compiled program, and what of it is ever written.
With 'run' the binary is started (ZAPO_BENCH_WAKE=1 app), inspected at its first idle window and killed."""
import collections, os, re, subprocess, sys

def out(*a):
    return subprocess.run(a, capture_output=True, text=True, check=True).stdout

path = os.path.realpath(sys.argv[1])
secs = {}
for l in out('readelf', '-SW', path).splitlines():
    m = re.match(r'\s*\[\s*\d+\]\s+(\S+)\s+(\S+)\s+([0-9a-f]+)\s+([0-9a-f]+)\s+([0-9a-f]+)', l)
    if m:
        secs[m[1]] = (m[2], int(m[3], 16), int(m[4], 16), int(m[5], 16))
relocs = sorted(int(m[1], 16) for m in re.finditer(r'^([0-9a-f]{8,})\s+[0-9a-f]+\s+R_', out('readelf', '-rW', path), re.M))
syms = []
for l in out('nm', '-S', '-n', '--defined-only', path).splitlines():
    f = l.split()
    if len(f) == 4:
        syms.append((int(f[0], 16), int(f[1], 16), f[2], f[3]))
import bisect

def group(name):
    g = re.sub(r'\.\d+$', '', name)
    g = re.sub(r'[0-9a-z]*\d[0-9a-z]*', 'N', g)
    return g[:40]

for s in ('.text', '.rodata', '.eh_frame', '.data.rel.ro', '.data', '.bss', '.got', '.got.plt', '.rela.dyn'):
    if s in secs:
        _, a, _, n = secs[s]
        print('SEC %s bytes=%d relocs=%d' % (s, n, bisect.bisect_left(relocs, a + n) - bisect.bisect_left(relocs, a)))

live = {}
if len(sys.argv) > 2:
    env = dict(os.environ, ZAPO_BENCH_WAKE='1')
    p = subprocess.Popen([path], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    try:
        for l in p.stderr:
            if l.startswith('LABWIN begin'):
                break
        else:
            sys.exit('datasec: the app never reached its idle window')
        base = None
        for l in open('/proc/%d/maps' % p.pid):
            f = l.split()
            if len(f) > 5 and f[5] == path and int(f[2], 16) == 0:
                base = int(f[0].split('-')[0], 16)
                break
        first = min(int(m[2], 16) for m in (re.match(r'\s*(LOAD)\s+\S+\s+(0x[0-9a-f]+)', l) for l in out('readelf', '-lW', path).splitlines()) if m)
        bias = base - first
        for s in ('.data', '.data.rel.ro'):
            if s in secs:
                _, a, off, n = secs[s]
                mem = subprocess.run(['sudo', 'dd', 'if=/proc/%d/mem' % p.pid, 'bs=1M', 'iflag=skip_bytes,count_bytes', 'skip=%d' % (bias + a), 'count=%d' % n, 'status=none'], capture_output=True, check=True).stdout
                with open(path, 'rb') as fh:
                    fh.seek(off)
                    disk = fh.read(n)
                assert len(mem) == n == len(disk), (s, len(mem), len(disk), n)
                live[s] = (mem, disk)
    finally:
        p.kill()

for s in ('.data', '.data.rel.ro'):
    if s not in secs:
        continue
    _, a, _, n = secs[s]
    tot = collections.Counter(); written = collections.Counter(); reloc = collections.Counter(); cnt = collections.Counter()
    covered = 0
    mem, disk = live.get(s, (None, None))
    reloc_at = set()
    for r in relocs[bisect.bisect_left(relocs, a):bisect.bisect_left(relocs, a + n)]:
        reloc_at.update(range(r - a, r - a + 8))
    for addr, size, kind, name in syms:
        if not (a <= addr < a + n) or size == 0:
            continue
        g = group(name); tot[g] += size; cnt[g] += 1; covered += size
        o = addr - a
        nr = sum(1 for i in range(o, o + size) if i in reloc_at)
        reloc[g] += nr
        if mem is not None and any(mem[i] != disk[i] and i not in reloc_at for i in range(o, o + size)):
            written[g] += size
    print('DATA %s bytes=%d in_symbols=%d written_bytes(whole symbols)=%d reloc_bytes=%d' % (s, n, covered, sum(written.values()), len(reloc_at)))
    for g, v in tot.most_common(25):
        print('DATA %s group=%s n=%d bytes=%d written=%d reloc=%d' % (s, g, cnt[g], v, written[g], reloc[g]))
