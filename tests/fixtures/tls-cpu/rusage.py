import os, sys, time
start = time.monotonic_ns()
pid = os.posix_spawnp(sys.argv[1], sys.argv[1:], os.environ, file_actions=[(os.POSIX_SPAWN_OPEN, 1, "/dev/null", os.O_WRONLY, 0)])
_, status, ru = os.wait4(pid, 0)
wall = time.monotonic_ns() - start
if status != 0:
    sys.exit(1)
print(round((ru.ru_utime + ru.ru_stime) * 1e6), round(ru.ru_utime * 1e6), round(ru.ru_stime * 1e6), wall // 1000, ru.ru_maxrss)
