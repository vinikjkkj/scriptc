# idlemap (lab): resident pages of the program's own image at the idle point, by ELF section and by symbol (/proc/<pid>/pagemap present bit).
import os, re, struct, subprocess, sys, bisect


def report(pid, exe, tag):
    exe = os.path.realpath(exe)
    maps = []
    for l in open(f'/proc/{pid}/maps'):
        f = l.split()
        lo, hi = (int(x, 16) for x in f[0].split('-'))
        maps.append((lo, hi, f[1], int(f[2], 16), f[5] if len(f) > 5 else ''))
    mine = [m for m in maps if m[4] == exe]
    if not mine:
        print('SMAPSIDLEMAP|%s|no mapping of %s' % (tag, exe), file=sys.stderr)
        return
    img_lo, img_end = min(m[0] for m in mine), max(m[1] for m in mine)
    secs = []
    for l in subprocess.run(['readelf', '-SW', exe], capture_output=True, text=True).stdout.split('\n'):
        m = re.match(r'\s*\[\s*\d+\]\s+(\S+)\s+\S+\s+([0-9a-f]+)\s+[0-9a-f]+\s+([0-9a-f]+)\s+\S+\s+(\S*)', l)
        if m and 'A' in m.group(4):
            secs.append((int(m.group(2), 16), int(m.group(3), 16), m.group(1)))
    pie = bool(secs) and min(s[0] for s in secs) < img_lo
    bias = img_lo if pie else 0
    pages = []
    with open(f'/proc/{pid}/pagemap', 'rb') as pm:
        for lo, hi, perms, off, path in maps:
            inside = path == exe or (path == '' and lo >= img_lo and lo <= img_end)
            if not inside:
                continue
            pm.seek(lo // 4096 * 8)
            data = pm.read((hi - lo) // 4096 * 8)
            for i in range(len(data) // 8):
                if struct.unpack_from('<Q', data, i * 8)[0] >> 63:
                    pages.append(lo + i * 4096)
    syms = []
    for l in subprocess.run(['nm', '-n', '-S', '--defined-only', exe], capture_output=True, text=True).stdout.split('\n'):
        f = l.split()
        if len(f) == 4:
            syms.append((int(f[0], 16) + bias, int(f[1], 16), f[3]))
    starts = [s[0] for s in syms]
    bysec, bysym = {}, {}
    for p in pages:
        for a, n, name in secs:
            o = min(p + 4096, a + bias + n) - max(p, a + bias)
            if o > 0:
                bysec[name] = bysec.get(name, 0) + o
                i = max(bisect.bisect_right(starts, p) - 1, 0)
                while i < len(syms) and syms[i][0] < p + 4096:
                    s, sz, sn = syms[i]
                    ov = min(p + 4096, s + sz, a + bias + n) - max(p, s, a + bias)
                    if ov > 0:
                        d = bysym.setdefault(name, {})
                        d[sn] = d.get(sn, 0) + ov
                    i += 1
    print('SMAPSIDLEMAP|%s|resident_pages=%d|symbols=%d|sections %s' % (tag, len(pages), len(syms), ' '.join('%s=%d' % kv for kv in sorted(bysec.items(), key=lambda kv: -kv[1]))), file=sys.stderr)
    for name, total in sorted(bysec.items(), key=lambda kv: -kv[1])[:6]:
        d = bysym.get(name, {})
        print('SMAPSIDLEMAP|%s|%s|resident=%d|named=%d|%s' % (tag, name, total, sum(d.values()), ' '.join('%s=%d' % kv for kv in sorted(d.items(), key=lambda kv: -kv[1])[:12])), file=sys.stderr)
