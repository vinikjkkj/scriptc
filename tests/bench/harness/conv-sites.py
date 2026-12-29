# conv-sites.py <dir>... (LAB, ram10): the converter names (LABW lines) and the text of every function that calls a converter, from the emitted C
import os, re, sys
names, funcs = [], []
for root in sys.argv[1:]:
    for d, _, fs in os.walk(root):
        for f in fs:
            p = os.path.join(d, f)
            if not f.endswith('.c'): continue
            s = open(p, errors='replace').read()
            if 'sc_lab_conv(' not in s: continue
            names += re.findall(r'^\s*"(LABW\|.*\|)",$', s, re.M)
            head, body = None, []
            for line in s.split('\n'):
                if head is None:
                    if line and not line[0].isspace() and line.rstrip().split(' /*')[0].endswith('{'): head, body = line, [line]
                    continue
                body.append(line)
                if line.startswith('}'):
                    if not re.search(r'\bsc_d[ca]_', head) and any(re.search(r'\bsc_d[ca]_\w+\(', l) for l in body[1:]): funcs.append('\n'.join(body))
                    head = None
            break
if not names: sys.exit('conv-sites: no instrumented C found in ' + ' '.join(sys.argv[1:]))
os.makedirs('conv', exist_ok=True)
open('conv/names.txt', 'w').write('\n'.join(sorted(set(names))) + '\n')
open('conv/sites.c', 'w').write('\n\n'.join(funcs) + '\n')
print('converters', len(set(names)), 'calling functions', len(funcs))
