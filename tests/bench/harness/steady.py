"""steady.py steady|count <perf-script.txt> <app pid> <cases> <label> <mode> <folded-out> (LAB): whole-process on-CPU samples (4000 Hz) or
syscalls of one steady window, per case."""
import sys, re, collections
kind, txt, pid, cases, label, mode, out = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), sys.argv[5], sys.argv[6], sys.argv[7]
tag = '%s %s' % (label, mode)
if kind == 'count':
    NAME = {0: 'read', 1: 'write', 3: 'close', 7: 'poll', 8: 'lseek', 9: 'mmap', 10: 'mprotect', 11: 'munmap', 12: 'brk', 14: 'rt_sigprocmask', 16: 'ioctl', 19: 'readv', 20: 'writev', 24: 'sched_yield', 28: 'madvise',
            35: 'nanosleep', 41: 'socket', 42: 'connect', 43: 'accept', 44: 'sendto', 45: 'recvfrom', 46: 'sendmsg', 47: 'recvmsg', 48: 'shutdown', 49: 'bind', 51: 'getsockname', 52: 'getpeername', 54: 'setsockopt', 55: 'getsockopt', 56: 'clone', 72: 'fcntl', 186: 'gettid', 202: 'futex',
            228: 'clock_gettime', 230: 'clock_nanosleep', 232: 'epoll_wait', 233: 'epoll_ctl', 257: 'openat', 270: 'pselect6', 271: 'ppoll', 281: 'epoll_pwait', 283: 'timerfd_create', 286: 'timerfd_settime', 288: 'accept4', 290: 'eventfd2', 291: 'epoll_create1', 318: 'getrandom', 426: 'io_uring_enter', 435: 'clone3', 441: 'epoll_pwait2'}
    head = re.compile(r'^\s*(\d+)\s+\d+\.\d+:\s+raw_syscalls:sys_enter:\s+NR (\d+) ')
    tot = [collections.Counter(), collections.Counter()]
    for line in open(txt, errors='replace'):
        m = head.match(line)
        if m:
            nr = int(m.group(2))
            tot[int(m.group(1)) != pid][NAME.get(nr, str(nr))] += 1
    for who, t in zip(('main', 'other'), tot):
        print('SYS %s %-5s total_per_case=%.2f | %s' % (tag, who, sum(t.values()) / cases, ', '.join('%s %.3f' % (k, v / cases) for k, v in t.most_common(24))))
    sys.exit(0)
head = re.compile(r'^\s*(\d+)\s+(\d+\.\d+):\s*$')
folded, cur, main = collections.Counter(), None, False
def flush():
    if cur: folded[(main, ';'.join(reversed(cur)))] += 1
for line in open(txt, errors='replace'):
    m = head.match(line)
    if m:
        flush()
        cur, main = [], int(m.group(1)) == pid
    elif cur is not None and line.strip():
        p = line.split(None, 1)
        if len(p) == 2:
            sym, _, dso = p[1].rstrip().rpartition(' (')
            sym = re.sub(r'\+0x[0-9a-f]+$', '', sym or p[1].strip())
            dso = dso.rstrip(')').rsplit('/', 1)[-1]
            if 'kernel' in dso: sym = '[k] ' + sym
            elif sym == '[unknown]' or dso.startswith(('libc', 'libssl', 'libcrypto', 'ld-')): sym = '%s {%s}' % (sym, dso)
            cur.append(sym.replace(';', ':'))
flush()
ms = lambda k: k * 0.25 / cases
tot = sum(folded.values())
kern = sum(v for (m, k), v in folded.items() if k.rsplit(';', 1)[-1].startswith('[k] '))
onmain = sum(v for (m, k), v in folded.items() if m)
print('PROF %s samples=%d cpu_ms_per_case=%.3f main=%.3f other=%.3f kernel_self=%.3f' % (tag, tot, ms(tot), ms(onmain), ms(tot - onmain), ms(kern)))
leaf = collections.Counter()
for (m, k), v in folded.items(): leaf[k.rsplit(';', 1)[-1]] += v
for k, v in leaf.most_common(45): print('PROFSELF %s %.4f %s' % (tag, ms(v), k[:140]))
with open(out, 'w') as f:
    f.write('# cases %d hz 4000\n' % cases)
    for (m, k), v in folded.most_common(): f.write('%s %d %s\n' % ('M' if m else 'o', v, k))
