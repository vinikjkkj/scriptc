"""syscount.py <perf-script.txt> <app pid> <cases.json> <shift> (LAB): the syscalls made between each create request and the arrival of its load
SELECT, per case, on the main thread and on the others, plus one median case listed in full."""
import sys, re, json, bisect, collections
txt, pid, cases, shift = sys.argv[1], int(sys.argv[2]), json.load(open(sys.argv[3])), float(sys.argv[4])
NAME = {0: 'read', 1: 'write', 3: 'close', 7: 'poll', 9: 'mmap', 10: 'mprotect', 11: 'munmap', 12: 'brk', 16: 'ioctl', 19: 'readv', 20: 'writev', 24: 'sched_yield', 28: 'madvise',
        35: 'nanosleep', 41: 'socket', 42: 'connect', 44: 'sendto', 45: 'recvfrom', 46: 'sendmsg', 47: 'recvmsg', 48: 'shutdown', 54: 'setsockopt', 72: 'fcntl', 186: 'gettid', 202: 'futex',
        228: 'clock_gettime', 230: 'clock_nanosleep', 232: 'epoll_wait', 233: 'epoll_ctl', 257: 'openat', 270: 'pselect6', 271: 'ppoll', 281: 'epoll_pwait', 288: 'accept4', 290: 'eventfd2', 318: 'getrandom', 426: 'io_uring_enter', 441: 'epoll_pwait2'}
head = re.compile(r'^\s*(\d+)\s+(\d+\.\d+):\s+raw_syscalls:sys_enter:\s+NR (\d+) \(([^)]*)\)')
ev = []
for line in open(txt, errors='replace'):
    m = head.match(line)
    if m:
        nr = int(m.group(3))
        ev.append((float(m.group(2)) + shift, int(m.group(1)) == pid, NAME.get(nr, str(nr)), m.group(4)))
ev.sort(key=lambda e: e[0])
ts = [e[0] for e in ev]
rows = []
for c in cases:
    if c.get('loadAt') is None: continue
    w = ev[bisect.bisect_left(ts, c['createSent']):bisect.bisect_right(ts, c['loadAt'])]
    rows.append(((c['loadAt'] - c['createSent']) * 1000, c, w))
rows.sort(key=lambda r: r[0])
body = rows[: max(1, int(len(rows) * 0.9))]  # the p50 question: leave the slowest tenth out
n = len(body)
print('SYS events %d, cases %d, counted %d (fastest 90%%), create->load ms p50 %.2f' % (len(ev), len(rows), n, rows[len(rows) // 2][0]))
for who, main in (('main', True), ('other', False)):
    tot = collections.Counter(e[2] for r in body for e in r[2] if e[1] == main)
    print('SYS %-5s per case: total %.1f | %s' % (who, sum(tot.values()) / n, ', '.join('%s %.2f' % (k, v / n) for k, v in tot.most_common(16))))
ms, c, w = rows[len(rows) // 2]
print('SYS median case %s %.2f ms, %d calls' % (c['id'], ms, len(w)))
for t, main, name, args in w[:200]:
    print('SYSQ %7.3f %s %-14s %s' % ((t - c['createSent']) * 1000, 'M' if main else 'o', name, args[:60]))
