#!/usr/bin/env python3
# lab/dynmysql: pgdiag.py <port> <strace -f -tt -T -yy file>... : per connection to <port>, the request/reply exchanges
# (writes until the first reply), how long each waits, how long the client takes before its next write, and TCP_NODELAY.
import collections, re, sys

port = sys.argv[1]
HEAD = re.compile(r'^(\d+)\s+(\d\d):(\d\d):(\d\d\.\d+)\s+(.*)$')
SOCK = re.compile(r'^(\w+)\((\d+)<TCP(?:v6)?:\[([^\]]*)->([^\]]*)\]>(.*)$')


def pct(xs, q):
    return sorted(xs)[min(len(xs) - 1, int(q * len(xs)))] if xs else 0.0


def dist(name, xs):
    print('%-44s n=%-6d p50=%.2f p90=%.2f p99=%.2f max=%.2f sum_s=%.1f ms_ge20=%d' % (
        name, len(xs), pct(xs, .5), pct(xs, .9), pct(xs, .99), max(xs or [0]), sum(xs) / 1000.0, sum(1 for x in xs if x >= 20)))


for path in sys.argv[2:]:
    pending, conns, opts, calls = {}, collections.defaultdict(list), collections.Counter(), collections.Counter()
    nodelay = collections.Counter()  # every TCP_NODELAY of the process: one asked before connect has no peer to filter on yet
    for line in open(path, errors='replace'):
        m = HEAD.match(line.rstrip('\n'))
        if not m:
            continue
        pid, rest = m.group(1), m.group(5)
        t = int(m.group(2)) * 3600 + int(m.group(3)) * 60 + float(m.group(4))
        if rest.endswith('<unfinished ...>'):
            pending[pid] = (t, rest[:-len('<unfinished ...>')])
            continue
        start = t
        if rest.startswith('<... '):
            if pid not in pending:
                continue
            start, head = pending.pop(pid)
            rest = head + rest.split('resumed>', 1)[1]
        o = re.search(r'^setsockopt\(.*TCP_NODELAY, \[(\d+)\]', rest)
        if o:
            nodelay['TCP_NODELAY=' + o.group(1)] += 1
        if (o or (rest.startswith('connect(') and 'htons(%s)' % port in rest)) and sum(nodelay.values()) < 40:
            print('  raw %s %.6f %s' % (path.rsplit('/', 1)[-1], t, rest[:170]))
        s = SOCK.match(rest)
        if not s or not s.group(4).endswith(':' + port):
            continue
        call, conn, tail = s.group(1), s.group(2) + ' ' + s.group(3), s.group(5)
        ret = re.search(r'=\s+(-?\d+)(?:\s+\w+ \([^)]*\))?\s*(?:<([\d.]+)>)?\s*$', tail)
        n, dur = (int(ret.group(1)), float(ret.group(2) or 0)) if ret else (-1, 0.0)
        if call == 'setsockopt':
            o = re.search(r'TCP_NODELAY, \[(\d+)\]', tail)
            if o:
                opts['TCP_NODELAY=' + o.group(1)] += 1
            continue
        if call in ('sendto', 'sendmsg', 'write', 'writev') and n > 0:
            conns[conn].append((start, 'w', n))
            calls[call] += 1
        elif call in ('recvfrom', 'recvmsg', 'read') and n > 0:
            conns[conn].append((start + dur, 'r', n))
    print('===== %s: connections to :%s = %d; write calls %s; setsockopt %s; all TCP_NODELAY calls %s' % (path.rsplit('/', 1)[-1], port, len(conns), dict(calls), dict(opts), dict(nodelay)))
    lat = collections.defaultdict(list)
    think, gaps, sizes = [], [], collections.Counter()
    for ev in conns.values():
        ev.sort()
        i = 0
        last_reply = None
        while i < len(ev):
            if ev[i][1] != 'w':
                last_reply = ev[i][0]
                i += 1
                continue
            j = i
            while j < len(ev) and ev[j][1] == 'w':
                j += 1
            if last_reply is not None:
                think.append((ev[i][0] - last_reply) * 1000)
            k = j - i
            sizes[min(k, 8)] += 1
            if k > 1:
                gaps.append((ev[j - 1][0] - ev[i][0]) * 1000)
            if j < len(ev):
                lat[min(k, 3)].append((ev[j][0] - ev[i][0]) * 1000)
            i = j
    print('writes per exchange (8 = 8 or more): %s' % dict(sorted(sizes.items())))
    for k in sorted(lat):
        dist('ms first write -> first reply, %s writes' % (k if k < 3 else '3+'), lat[k])
    dist('ms first write -> last write (multi-write)', gaps)
    dist('ms last reply -> next write (client side)', think)
