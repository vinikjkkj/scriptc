#!/usr/bin/env python3
"""replay.py (LAB, ram10): resident read-only data under 64 KiB fault-around, today's addresses against a layout with long texts moved behind.
  replay.py <binary> <accesses from readtrace> <label>    records {u32 offset, u16 length, u8 bits}: bit 0 = ever (peak), bit 1 = traffic phase
  Three replays of the same trace: strict = every loaded byte touches its page wherever its text goes; nospill = strict without the long texts
  that only a strlen running past a neighbour loaded; rule64 = a long text counts only when more than 64 of its bytes are loaded.
  replay.py planted <binary> <bits>                           control: which pages of planted_table were loaded"""
import sys, re, subprocess, bisect, collections, struct
PG, WIN = 4096, 65536
def run(*a): return subprocess.run(a, capture_output=True, text=True, errors='replace').stdout

def trace(path, size=None):
    """(accesses, one byte per image byte with the phase bits)"""
    raw = open(path, 'rb').read()
    acc = list(struct.iter_unpack('<IHB', raw))
    top = size or max((o + n for o, n, _ in acc), default=0)
    bits = bytearray(top)
    for o, n, b in acc:
        for i in range(o, min(o + n, top)): bits[i] |= b
    return acc, bits

def sections(binary):
    out = []
    for l in run('readelf', '-SW', binary).split('\n'):
        m = re.match(r'\s*\[\s*\d+\]\s+(\S+)\s+\S+\s+([0-9a-f]+)\s+([0-9a-f]+)\s+([0-9a-f]+)\s+\S+\s+(\S*)', l)
        if m and 'A' in m[5]: out.append((m[1], int(m[2], 16), int(m[3], 16), int(m[4], 16), m[5]))
    return out

def rsegments(binary):
    """[lo, hi) of the read-only PT_LOAD segments: a fault-around window never leaves its mapping"""
    out = []
    for l in run('readelf', '-lW', binary).split('\n'):
        f = l.split()
        if len(f) >= 8 and f[0] == 'LOAD' and ''.join(f[6:-1]) == 'R': out.append((int(f[2], 16), int(f[2], 16) + int(f[5], 16)))
    return out

def around(touched, segs):
    pages = set()
    for lo, hi in segs: pages |= windows([a for a in touched if lo // PG * PG <= a < hi], lo, hi)
    return pages

def symbols(binary):
    out = []
    for l in run('nm', '-n', '-S', '--defined-only', binary).split('\n'):
        p = l.split()
        if len(p) == 4: out.append((int(p[0], 16), int(p[1], 16), p[3], p[2]))
    return out

def windows(touched, lo, hi):
    """pages made resident in [lo,hi) by a fault on every touched address"""
    pages = set()
    for a in touched:
        w = a // WIN * WIN
        for q in range(max(w, lo // PG * PG), min(w + WIN, hi), PG): pages.add(q)
    return pages

def touched_pages(bits, lo, hi, mask):
    return [a for a in range(lo // PG * PG, hi, PG) if any(b & mask for b in bits[max(a, lo):min(a + PG, hi)])]

def units(data, base, syms):
    """.rodata cut into named objects and, between them, NUL-terminated strings: (start, end, kind)"""
    out = []
    objs = sorted((a, a + n) for a, n, _, t in syms if n > 0 and base <= a < base + len(data))
    at = base
    def gap(a, b):
        i = a
        while i < b:
            j = data.find(b'\0', i - base, b - base)
            e = b if j < 0 else base + j + 1
            s = data[i - base:e - base]
            text = len(s) > 1 and sum(1 for c in s if c >= 32 or c in (9, 10, 13)) >= 0.95 * (len(s) - 1)
            out.append((i, e, 'str' if text else 'gap')); i = e
    for a, b in objs:
        if a < at: continue
        if a > at: gap(at, a)
        out.append((a, b, 'sym')); at = b
    if at < base + len(data): gap(at, base + len(data))
    return out

def text_kind(s, ref):
    t = s[:4000].decode('utf-8', 'replace')
    if re.search(r'icu|locale|^u[a-z]*_|^ures|^udat|^ucnv', ref, re.I): return 'locale/ICU text'
    if re.search(r'function\s*[\w$]*\(|=>|\bprototype\b|\bvar |\bconst ', t): return 'embedded JS'
    if re.search(r'SSL|TLS|[Cc]ertificate|handshake|cipher|X509|PEM', t) or re.search(r'^(SSL|tls|ssl|X509|EVP|ossl|mbedtls|br_)', ref): return 'TLS/crypto messages'
    if sum(1 for c in t if ord(c) > 127) > len(t) // 5: return 'locale/ICU text'
    return 'others'

def referrers(binary, starts, syms):
    """address of a text -> the first symbol that refers to it (code by rip-relative comment, data by RELATIVE relocation)"""
    names = sorted((a, n, s) for a, n, s, _ in syms if n > 0)
    keys = [x[0] for x in names]
    def owner(a):
        i = bisect.bisect_right(keys, a) - 1
        return names[i][2] if i >= 0 and a < names[i][0] + names[i][1] else '?'
    ref = {}
    fn = '?'
    p = subprocess.Popen(['objdump', '-d', '--no-show-raw-insn', binary], stdout=subprocess.PIPE, text=True, errors='replace')
    for l in p.stdout:
        if l and l[0] in '0123456789abcdef' and l.rstrip().endswith('>:'): fn = l.split('<', 1)[1].rstrip()[:-2]; continue
        m = re.search(r'# ([0-9a-f]+)\b', l)
        if m:
            a = int(m[1], 16)
            if a in starts and a not in ref: ref[a] = fn
    p.wait()
    for l in run('readelf', '-rW', binary).split('\n'):
        f = l.split()
        if len(f) == 4 and f[2] == 'R_X86_64_RELATIVE':
            a = int(f[3], 16)
            if a in starts and a not in ref: ref[a] = owner(int(f[0], 16))
    return ref

def main(binary, bitsfile, label):
    secs = sections(binary)
    accs, bits = trace(bitsfile, max(a + n for _, a, _, n, _ in secs))
    syms = symbols(binary)
    blob = open(binary, 'rb').read()
    accs.sort()
    offs = [a[0] for a in accs]
    ro = [s for s in secs if 'W' not in s[4] and 'X' not in s[4]]
    segs = rsegments(binary)
    print(f'SEGS {label} ' + ' '.join(f'{lo:x}-{hi:x}' for lo, hi in segs))
    name, base, off, size, _ = next(s for s in secs if s[0] == '.rodata')
    data = blob[off:off + size]
    us = units(data, base, syms)
    relro_kb = sum(((a + n + PG - 1) // PG - a // PG) * 4 for nm_, a, _, n, _ in secs if nm_ in ('.data.rel.ro', '.got'))
    strs = [u for u in us if u[2] == 'str']
    print(f'UNITS {label} rodata={size // 1024}kB named={sum(b - a for a, b, k in us if k == "sym") // 1024}kB strings={sum(b - a for a, b, _ in strs) // 1024}kB ({len(strs)}) long256={sum(b - a for a, b, _ in strs if b - a >= 256) // 1024}kB long1024={sum(b - a for a, b, _ in strs if b - a >= 1024) // 1024}kB other={sum(b - a for a, b, k in us if k == "gap") // 1024}kB relro+got={relro_kb}kB')
    ref = referrers(binary, {a for a, b, _ in strs if b - a >= 256}, syms)
    for phase, mask in (('traffic', 2), ('peak', 1)):
        # loads outside .rodata keep their place (other read-only sections of the same mappings)
        others = []
        for nm_, a, _, n, fl in ro:
            if nm_ in ('.rodata', '.data.rel.ro', '.got') or n == 0: continue
            others += [(nm_, t) for t in touched_pages(bits, a, a + n, mask)]
        otherpages = around([t for _, t in others], segs)
        loaded = {(a, b): sum(1 for x in bits[a:b] if x & mask) for a, b, k in us if k == 'str' and b - a >= 256}
        def spill_only(a, b):
            """every load that touches [a,b) is a vector load of a neighbour: it starts before the text, or starts in its tail and runs past its end"""
            for o, n, bb in accs[bisect.bisect_left(offs, a - 64):bisect.bisect_left(offs, b)]:
                if not bb & mask or o + n <= a: continue
                if n < 16 or (o >= a and o + n <= b) or o == a: return False
            return True
        suspects = [(a, b) for (a, b), n in loaded.items() if 0 < n <= 64]
        spills = {(a, b) for a, b in suspects if spill_only(a, b)}
        def replay(T, mode):
            moved = [(a, b) for a, b, k in us if k == 'str' and T and b - a >= T]
            movedset = set(moved)
            order = [(a, b) for a, b, _ in us if (a, b) not in movedset] + moved
            drop = set() if mode == 'strict' else spills if mode == 'nospill' else set(suspects)
            new = base
            touched = set()
            for a, b in order:
                if (a, b) not in drop:
                    for i in range(a, b):
                        if bits[i] & mask: touched.add((new + i - a) // PG * PG)
                new += b - a
            return len(around(touched, segs) | otherpages) * 4
        got = {}
        for mode in ('strict', 'nospill', 'rule64'):
            t0, t256, t1024 = replay(0, mode), replay(256, mode), replay(1024, mode)
            got[mode] = t256
            print(f'REPLAY {label} {phase} {mode} today={t0 + relro_kb} moved256={t256 + relro_kb} moved1024={t1024 + relro_kb} gain256={t0 - t256} gain1024={t0 - t1024} (kB, relro+got {relro_kb} included)')
        print(f'DIFF {label} {phase} strict-rule64={got["strict"] - got["rule64"]}kB long texts with 1..64 loaded bytes={len(suspects)} of which spill-only={len(spills)} ({sum(b - a for a, b in spills) // 1024}kB of text), real reads={len(suspects) - len(spills)} ({sum(b - a for a, b in suspects if (a, b) not in spills) // 1024}kB of text)')
        for a, b in sorted(suspects, key=lambda u: u[0] - u[1])[:40]:
            head = data[a - base:a - base + 48].decode('utf-8', 'replace').replace(chr(10), ' ')
            print(f'SUSPECT {label} {phase} {"spill" if (a, b) in spills else "REAL"} at={a:x} size={b - a} loaded={loaded[(a, b)]} ref={ref.get(a, "?")[:40]} text={head!r}')
        def read(a, b):
            return loaded[(a, b)] > 64 if b - a >= 256 else any(x & mask for x in bits[a:b])
        was = {(a, b): read(a, b) for a, b, _ in strs}
        res = around(touched_pages(bits, base, base + size, mask), segs)
        acc = collections.Counter(); longk = collections.Counter(); who = collections.Counter()
        for a, b, k in us:
            inres = sum(min(b, p + PG) - max(a, p) for p in range(a // PG * PG, b, PG) if p in res)
            if not inres: continue
            if k != 'str':
                acc['not text: named objects' if k == 'sym' else 'not text: unnamed bytes'] += inres
            elif was[(a, b)]:
                acc['(c) read, long' if b - a >= 256 else '(c) read, short'] += inres
            elif b - a >= 256:
                acc['(a) long never read'] += inres
                r = ref.get(a, '?')
                kind = text_kind(data[a - base:b - base], r)
                longk[kind] += inres
                who[(kind, re.sub(r'(_\d+|\.\d+)+$', '', r)[:48])] += inres
            else:
                acc['(b) short never read'] += inres
        print(f'CLASS {label} {phase} resident-rodata={len(res) * 4}kB: ' + ' | '.join(f'{k}={v // 1024}' for k, v in sorted(acc.items())))
        print(f'LONG {label} {phase} ' + ' | '.join(f'{k}={v // 1024}kB' for k, v in longk.most_common()))
        for (kind, r), v in who.most_common(14): print(f'WHO {label} {phase} {v // 1024}kB {kind} <- {r}')

def planted(binary, bitsfile):
    _, bits = trace(bitsfile)
    a, n = next((x, y) for x, y, s, _ in symbols(binary) if s == 'planted_table')
    bits.extend(bytes(max(0, a + n - len(bits))))
    hit = [(p - a) // PG for p in touched_pages(bits, a, a + n, 1)]
    print(f'PLANTED loaded pages={len(hit)} of {n // PG}: {hit[:20]}')

if __name__ == '__main__':
    if sys.argv[1] == 'planted': planted(sys.argv[2], sys.argv[3])
    else: main(sys.argv[1], sys.argv[2], sys.argv[3])
