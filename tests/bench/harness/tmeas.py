# tmeas.py <out> <cmd...>: peak RSS (kB), user s, system s, minor faults and exit status of one run, from wait4.
import os, sys
pid = os.fork()
if pid == 0:
    os.execvp(sys.argv[2], sys.argv[2:])
_, status, ru = os.wait4(pid, 0)
open(sys.argv[1], 'w').write(f'{ru.ru_maxrss} {ru.ru_utime} {ru.ru_stime} {ru.ru_minflt} {status}\n')
sys.exit(os.waitstatus_to_exitcode(status))
