# tmpl-extract.py <name> <dir>... (LAB, ram10): the walkers of the 121-field record from the emitted C, with their struct, constructor and release
import os, re, sys
out = []
for root in sys.argv[2:]:
    for d, _, fs in os.walk(root):
        for f in fs:
            if not f.endswith('.c'): continue
            s = open(os.path.join(d, f), errors='replace').read()
            if 'sc_dc_53c8ih(' not in s: continue
            walkers = {}
            for name in ('sc_dc_53c8ih', 'sc_da_36zb7b'):
                m = re.search(r'^(?:__attribute__[^\n]*?)?static [^\n;]*\b' + name + r'\([^;{]*\)\s*\{[^\n]*\n.*?^\}', s, re.M | re.S)
                if m: walkers[name] = m.group(0)
            out += list(walkers.values())
            rec = re.search(r'(sc_rs_r\d+)', walkers['sc_dc_53c8ih'].split('\n')[0]).group(1)
            for pat in (r'^(?:typedef )?struct ' + rec + r'\s*\{.*?^\}[^\n]*', r'^static [^\n;]*\bsc_(?:recnew|new|rnew)_' + rec[6:] + r'\b[^;{]*\{.*?^\}', r'^static [^\n;]*\bsc_r?release_' + rec[6:] + r'\b[^;{]*\{.*?^\}'):
                out += re.findall(pat, s, re.M | re.S)
            open(sys.argv[1], 'w').write('/* record ' + rec + ' */\n' + '\n\n'.join(out) + '\n')
            print('walkers', sorted(walkers), 'record', rec, 'bytes', sum(map(len, out))); sys.exit(0)
sys.exit('no C with sc_dc_53c8ih')
