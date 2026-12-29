# LAB: cpu.py <cwd> <bin>: run one binary to the end and print its user+system CPU in ms.
import resource, subprocess, sys
p = subprocess.run([sys.argv[2]], cwd=sys.argv[1], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
u = resource.getrusage(resource.RUSAGE_CHILDREN)
if p.returncode != 0:
    sys.stderr.write(p.stderr.decode(errors="replace")[-2000:])
    sys.exit(1)
print(f"{(u.ru_utime + u.ru_stime) * 1000:.1f}")
