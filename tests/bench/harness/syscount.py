# LAB: syscount.py <dir>: system calls per message from sys-<arm>.txt (perf script -F tid,time,event) and win-<arm>.json
# (request windows, CLOCK_MONOTONIC seconds): inside the request and in the gap after it, main thread and the others.
import bisect, collections, json, sys

d = sys.argv[1]
for arm in ("plain", "node"):
    j = json.load(open(f"{d}/win-{arm}.json"))
    win, pid = j["win"], j["pid"]
    starts = [w["s"] for w in win]
    n = collections.defaultdict(collections.Counter)
    for line in open(f"{d}/sys-{arm}.txt"):
        p = line.split()
        if len(p) < 3:
            continue
        tid, t, ev = int(p[0]), float(p[1].rstrip(":")), p[2].rstrip(":").split("sys_enter_")[-1]
        i = bisect.bisect_right(starts, t) - 1
        if i < 0 or (i == len(win) - 1 and t > win[i]["e"] + 1.0):
            continue
        where = ("in-request" if t <= win[i]["e"] else "after") + (" main" if tid == pid else " other-threads")
        n[where][ev] += 1
    for where in ("in-request main", "in-request other-threads", "after main", "after other-threads"):
        c = n[where]
        print(f"SYS {arm} {where}: per message total={sum(c.values()) / len(win):.1f} " + " ".join(f"{k}={v / len(win):.1f}" for k, v in c.most_common(14)))
