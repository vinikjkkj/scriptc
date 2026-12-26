#!/usr/bin/env python3
# lab/dynmysql: decode.py <log>... : the [decode] sites of the trace compiler, one line per site with its source text.
import collections, re, sys

sites = collections.defaultdict(set)
for log in sys.argv[1:]:
    program = log.rsplit('/', 1)[-1].replace('.build.log', '')
    for line in open(log, errors='replace'):
        m = re.match(r'\[decode\] (.+)@(\d+) (.*)$', line.rstrip('\n'))
        if m:
            sites[(m.group(1), int(m.group(2)), m.group(3))].add(program)
cache, per = {}, collections.Counter()
rows = []
for (path, at, shape), programs in sorted(sites.items()):
    if path not in cache:
        try:
            cache[path] = open(path, encoding='utf-8', errors='replace').read()
        except OSError:
            cache[path] = ''
    text = cache[path]
    start = text.rfind('\n', 0, at) + 1
    end = text.find('\n', at)
    short = re.sub(r'.*/(node_modules|tree|packages)/', r'\1/', path)
    per[short.split('/')[1] if '/' in short else short] += 1
    rows.append('%s:%d %s [%d programs] | %s' % (short, text.count('\n', 0, at) + 1, shape[:120], len(programs), text[start:end].strip()[:150]))
print('decode sites: %d (logs read: %d)' % (len(rows), len(sys.argv) - 1))
for k, v in per.most_common():
    print('  %5d %s' % (v, k))
print('\n'.join(rows))
