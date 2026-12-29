#!/usr/bin/env python3
"""constmap.py (LAB, ram10): which pages of the executable's read-only mappings are resident, split by section and by the symbol that owns the bytes.
  watch <out.jsonl> <binary>...   sample every 200 ms every process whose exe is one of the binaries (until the file <out>.stop exists)
  report <out.jsonl> <marks> <binary>...   tables at the VmRSS peak, during traffic and silent
With fault_around_bytes=4096 a page is present only if it was touched since the last drop."""
import sys, os, re, json, time, subprocess, bisect
PG = 4096

def kind_of(sym, sec):
    if sec in ('.eh_frame', '.eh_frame_hdr', '.gcc_except_table'): return 'unwind'
    if sec in ('.rela.dyn', '.rela.plt', '.dynsym', '.dynstr', '.gnu.hash', '.hash', '.gnu.version', '.gnu.version_r', '.interp') or sec.startswith('.note'): return 'loader/relocation'
    if sym is None: k = 'no symbol (merged C strings, padding)'
    elif re.match(r'sc_lit_', sym): k = 'string literals'
    elif re.match(r'sc_kgk', sym): k = 'record key tables'
    elif re.match(r'sc_(dclt|dcl_|da_|rkg)|.*(vtable|_vt_)', sym): k = 'class/shape descriptors'
    elif re.match(r'sc_fn_(text|name)', sym): k = 'function name/text tables'
    elif re.search(r'icu', sym, re.I): k = 'ICU'
    elif re.match(r'(JS_|js_|lre_|unicode_|qjs|__JS|bf_|dbuf)', sym): k = 'engine'
    elif re.search(r'(aes|sha\d|curve|25519|sbox|^K256|^K512|^k256|^Te\d|^Td\d|chacha|poly1305)', sym, re.I): k = 'crypto tables'
    elif sym.startswith('sc_'): k = 'other program tables'
    elif sym.startswith('scr_'): k = 'runtime tables'
    else: k = 'other library tables'
    return ('relro: ' if sec == '.data.rel.ro' else '') + k

def static(binary):
    secs = []
    for l in subprocess.run(['readelf', '-SW', binary], capture_output=True, text=True).stdout.split('\n'):
        m = re.match(r'\s*\[\s*\d+\]\s+(\S+)\s+\S+\s+([0-9a-f]+)\s+[0-9a-f]+\s+([0-9a-f]+)\s+\S+\s+(\S*)', l)
        if m and 'A' in m[4]: secs.append((int(m[2], 16), int(m[2], 16) + int(m[3], 16), m[1]))
    secs.sort()
    syms = []
    for l in subprocess.run(['nm', '-n', '-S', '--defined-only', binary], capture_output=True, text=True).stdout.split('\n'):
        p = l.split()
        if len(p) == 4 and p[2] not in 'tTwW': syms.append((int(p[0], 16), int(p[1], 16), p[3]))
    starts = [s[0] for s in syms]
    cache = {}
    def page(addr):
        r = cache.get(addr)
        if r is not None: return r
        r = {}
        for lo, hi, name in secs:
            a, b = max(lo, addr), min(hi, addr + PG)
            if a >= b: continue
            left = b - a
            i = max(0, bisect.bisect_right(starts, a) - 1)
            while i < len(syms) and syms[i][0] < b:
                s, n, sym = syms[i]; i += 1
                x, y = max(a, s), min(b, s + n)
                if x < y:
                    k = (name, kind_of(sym, name)); r[k] = r.get(k, 0) + (y - x); left -= y - x
            if left > 0:
                k = (name, kind_of(None, name)); r[k] = r.get(k, 0) + left
        cache[addr] = r
        return r
    return page

def present(pid, exe):
    """file-relative page addresses present in the r--p mappings of exe (and their count)"""
    maps = open(f'/proc/{pid}/maps').read().split('\n')
    rows = []
    for l in maps:
        p = l.split()
        if len(p) >= 6 and p[5] == exe: rows.append((int(p[0].split('-')[0], 16), int(p[0].split('-')[1], 16), p[1], int(p[2], 16)))
    if not rows: return []
    bias = min(r[0] for r in rows if r[3] == 0)
    out = []
    with open(f'/proc/{pid}/pagemap', 'rb', 0) as f:
        for lo, hi, perm, off in rows:
            if perm != 'r--p': continue
            f.seek(lo // PG * 8)
            d = f.read((hi - lo) // PG * 8)
            out += [lo - bias + i * PG for i in range(len(d) // 8) if d[i * 8 + 7] & 0x80]
    return out

def watch(out, bins):
    real = {os.path.realpath(b): b for b in bins}
    pages = {e: static(e) for e in real}
    f = open(out, 'w')
    while not os.path.exists(out + '.stop'):
        for d in os.listdir('/proc'):
            if not d.isdigit(): continue
            try:
                exe = os.readlink(f'/proc/{d}/exe')
                if exe not in real: continue
                rss = int(re.search(r'VmRSS:\s+(\d+)', open(f'/proc/{d}/status').read())[1])
                sums = {}
                pp = present(d, exe)
                for a in pp:
                    for k, v in pages[exe](a).items(): sums[k] = sums.get(k, 0) + v
                f.write(json.dumps({'t': time.time() * 1000, 'pid': int(d), 'exe': os.path.basename(exe), 'rss': rss, 'pages': len(pp), 'by': [[k[0], k[1], v] for k, v in sums.items()]}) + '\n')
                f.flush()
            except Exception: pass
        time.sleep(0.2)

def med(xs):
    s = sorted(xs); return s[len(s) // 2] if s else 0

def report(out, marks, bins):
    by = {}
    for l in open(out):
        r = json.loads(l); by.setdefault((r['exe'], r['pid']), []).append(r)
    mk = {}
    try:
        for l in open(marks):
            t, pid = l.split(); mk.setdefault(int(pid), []).append(float(t))
    except FileNotFoundError: pass
    for (exe, pid), rows in sorted(by.items(), key=lambda kv: kv[1][0]['t']):
        m = sorted(mk.get(pid, []))
        cells = {'peak': [max(rows, key=lambda r: r['rss'])]}
        if len(m) >= 3:
            near = lambda t: min(rows, key=lambda r: abs(r['t'] - t))
            cells['traffic'] = [near(t) for t in m[:-1]]; cells['silent'] = [near(m[-1])]
        print(f'CONSTPROC {exe} pid={pid} samples={len(rows)} marks={len(m)}')
        for name, rs in cells.items():
            keys = {(s, k) for r in rs for s, k, _ in r['by']}
            val = {k: med([next((v for s, kk, v in r['by'] if (s, kk) == k), 0) for r in rs]) for k in keys}
            print(f'CONST {exe} {pid} {name} total_kB={med([r["pages"] for r in rs]) * 4} rss_kB={med([r["rss"] for r in rs])}')
            kinds = {}
            for (s, k), v in val.items(): kinds[k] = kinds.get(k, 0) + v
            for k, v in sorted(kinds.items(), key=lambda x: -x[1]):
                if v >= 4096: print(f'KIND {exe} {pid} {name} {v // 1024} kB {k}')
            secs = {}
            for (s, k), v in val.items(): secs[s] = secs.get(s, 0) + v
            print(f'SECT {exe} {pid} {name} ' + ' '.join(f'{s}={v // 1024}' for s, v in sorted(secs.items(), key=lambda x: -x[1]) if v >= 4096))

def control(binary):
    nm = subprocess.run(['nm', '-S', binary], capture_output=True, text=True).stdout
    a, n = next((int(p[0], 16), int(p[1], 16)) for p in (l.split() for l in nm.split('\n')) if len(p) == 4 and p[3] == 'planted_table')
    c = subprocess.Popen([os.path.realpath(binary)], stdout=subprocess.PIPE)
    c.stdout.readline()
    hit = [(x - a) // PG for x in present(c.pid, os.path.realpath(binary)) if a <= x < a + n]
    c.wait()
    print(f'PLANTED kernel={open("/proc/sys/kernel/osrelease").read().strip()} pages_present={len(hit)} of {n // PG}: {hit[:20]}')

if __name__ == '__main__':
    if sys.argv[1] == 'control': control(sys.argv[2])
    elif sys.argv[1] == 'watch': watch(sys.argv[2], sys.argv[3:])
    else: report(sys.argv[2], sys.argv[3], sys.argv[4:])
