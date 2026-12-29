# LAB: resttrace.py <dir>: read strace-<arm>.txt (-f -ttt -T -yy -xx) and marks-<arm>.json of the REST send trace. Per arm: round trips to mysql per sent message,
# their overlap, send syscalls per statement, the main thread's blocked time per request, and the parameters of every statement by type and size.
import collections, json, re, statistics as st, sys

LINE = re.compile(r'^(\d+)\s+(\d+\.\d+)\s+(.*)$')
DUR = re.compile(r'<(\d+\.\d+)>\s*$')
FD = re.compile(r'^\w+\((\d+)<([A-Za-z0-9-]+:\[[^\]]*\]|[^>]*)>')
STR = re.compile(r'"((?:[^"\\]|\\.)*)"(\.\.\.)?')
TYPES = {1: "TINY", 2: "SHORT", 3: "LONG", 5: "DOUBLE", 6: "NULL", 8: "LONGLONG", 12: "DATETIME", 245: "JSON", 252: "BLOB", 253: "VAR_STRING", 246: "DECIMAL"}
FIXED = {1: 1, 2: 2, 3: 4, 5: 8, 8: 8}
SENDS = ("write", "writev", "sendto", "sendmsg")
RECVS = ("read", "readv", "recvfrom", "recvmsg")

def unx(s):
    return bytes.fromhex(s.replace("\\x", "")) if s.startswith("\\x") else s.encode("latin1", "replace")

def calls(path):
    pend, truncated = {}, 0
    for raw in open(path, encoding="latin1"):
        m = LINE.match(raw.rstrip("\n"))
        if not m:
            continue
        pid, ts, rest = m[1], float(m[2]), m[3]
        if rest.endswith("<unfinished ...>"):
            pend[pid] = (ts, rest[: -len("<unfinished ...>")])
            continue
        if rest.startswith("<... "):
            if pid not in pend:
                continue
            ts0, head = pend.pop(pid)
            rest = head + rest[rest.index("resumed>") + 8 :]
            ts = ts0
        d = DUR.search(rest)
        dur = float(d[1]) if d else 0.0
        name = rest.split("(", 1)[0]
        r = re.search(r"=\s*(-?\d+)[^=]*$", rest)
        ret = int(r[1]) if r else -1
        fd = FD.match(rest)
        conn = None
        if fd:
            conn = fd[2]
            if "\\x" in conn:
                conn = unx(conn).decode("latin1")
        data = b""
        if name in SENDS + RECVS and ret > 0:
            data = b"".join(unx(x[0]) for x in STR.findall(rest[rest.index(",") :]))[:ret]
            if len(data) < ret:
                truncated += 1
        yield pid, ts, dur, name, conn, data, ret
    print(f"  strace strings shorter than the return value: {truncated}")

class Stream:
    def __init__(self):
        self.buf = bytearray(); self.parts = []
    def feed(self, ts, end, data):
        self.parts.append((len(self.buf) + len(data), ts, end)); self.buf += data
    def packets(self):
        out, off, i = [], 0, 0
        while off + 4 <= len(self.buf):
            n = int.from_bytes(self.buf[off : off + 3], "little"); e = off + 4 + n
            if e > len(self.buf):
                break
            while i < len(self.parts) and self.parts[i][0] <= off:
                i += 1
            j = i
            while j < len(self.parts) - 1 and self.parts[j][0] < e:
                j += 1
            out.append((self.buf[off + 3], bytes(self.buf[off + 4 : e]), self.parts[i][1], self.parts[j][2], j - i + 1))
            off = e
        return out

def lenenc(b, o):
    f = b[o]
    if f < 251: return f, o + 1
    if f == 252: return int.from_bytes(b[o + 1 : o + 3], "little"), o + 3
    if f == 253: return int.from_bytes(b[o + 1 : o + 4], "little"), o + 4
    return int.from_bytes(b[o + 1 : o + 9], "little"), o + 9

def params(body, n):
    flags = body[5]; o = 10; attrs = bool(flags & 8)
    if attrs: n, o = lenenc(body, o)
    if not n: return []
    nulls = body[o : o + (n + 7) // 8]; o += (n + 7) // 8
    if body[o] != 1: return None
    o += 1; types = []
    for _ in range(n):
        types.append(body[o]); o += 2
        if attrs:
            l, o = lenenc(body, o); o += l
    out = []
    for i, t in enumerate(types):
        if nulls[i // 8] >> (i % 8) & 1:
            out.append(("NULL", 0)); continue
        if t in FIXED: size = FIXED[t]; o += size
        elif t == 12: size = body[o]; o += 1 + size
        else:
            size, o = lenenc(body, o); o += size
        out.append((TYPES.get(t, str(t)), size))
    return out

def analyse(arm, d):
    print(f"== {arm}")
    marks = [m for m in json.load(open(f"{d}/marks-{arm}.json")) if not m["warm"]]
    streams = collections.defaultdict(lambda: (Stream(), Stream()))
    waits, sends_by = collections.defaultdict(list), collections.Counter()
    other = []
    for pid, ts, dur, name, conn, data, ret in calls(f"{d}/strace-{arm}.txt"):
        if name in ("poll", "ppoll", "epoll_wait", "epoll_pwait", "epoll_pwait2"):
            waits[pid].append((ts, ts + dur)); continue
        if conn is None or ret <= 0:
            continue
        if ":3306]" in conn and "->" in conn:
            streams[conn][0 if name in SENDS else 1].feed(ts, ts + dur, data)
            if name in SENDS: sends_by[pid] += 1
        elif conn.startswith("TCP"):
            other.append((ts, pid, name in SENDS, ":18800" in conn, ret))
    main = sends_by.most_common(1)[0][0] if sends_by else None
    stmts, execs = {}, []
    for conn, (o, i) in streams.items():
        op, ip = o.packets(), i.packets()
        cmds = [p for p in op if p[0] == 0 and p[1]]
        for k, (seq, body, t0, t1, nsys) in enumerate(cmds):
            tnext = cmds[k + 1][2] if k + 1 < len(cmds) else float("inf")
            resp = [p for p in ip if t0 <= p[2] < tnext]
            end = max((p[3] for p in resp), default=t1); first = min((p[2] for p in resp), default=t1)
            rbytes = sum(len(p[1]) + 4 for p in resp)
            c = body[0]
            if c == 0x16 and resp and resp[0][1][0] == 0:
                stmts[(conn, int.from_bytes(resp[0][1][1:5], "little"))] = (body[1:].decode("utf8", "replace"), int.from_bytes(resp[0][1][7:9], "little"))
                execs.append(("PREPARE", t0, first, end, len(body) + 4, rbytes, nsys, None, conn))
            elif c == 0x17:
                sql, n = stmts.get((conn, int.from_bytes(body[1:5], "little")), ("statement prepared before the trace", None))
                execs.append((sql, t0, first, end, len(body) + 4, rbytes, nsys, params(body, n) if n is not None else None, conn))
            elif c == 0x03:
                execs.append(("QUERY " + body[1:60].decode("utf8", "replace"), t0, first, end, len(body) + 4, rbytes, nsys, None, conn))
            elif c != 0x19:
                execs.append((f"COMMAND {c:#x}", t0, first, end, len(body) + 4, rbytes, nsys, None, conn))
    execs.sort(key=lambda e: e[1])
    n = len(marks)
    med = lambda xs: st.median(xs) if xs else 0.0
    per = collections.defaultdict(list)
    trips, depth, union, total, inreq, reqms, gotms, blk, blkdb, blkother, wsends = [], [], [], [], [], [], [], [], [], [], []
    for k, m in enumerate(marks):
        s, e = m["s"], m["e"]
        upto = marks[k + 1]["s"] if k + 1 < n else m["got"] + 0.5
        mine = [x for x in execs if s <= x[1] < upto]
        for x in mine: per[x[0]].append(x)
        trips.append(len(mine)); inreq.append(sum(1 for x in mine if x[1] < e))
        iv = [(x[1], x[3]) for x in mine if x[1] < e]
        ev = sorted([(a, 1) for a, _ in iv] + [(b, -1) for _, b in iv])
        cur = peak = 0; busy = 0.0; last = None
        for t, step in ev:
            if cur > 0: busy += t - last
            cur += step; peak = max(peak, cur); last = t
        depth.append(peak); union.append(busy * 1000); total.append(sum(b - a for a, b in iv) * 1000)
        reqms.append((e - s) * 1000); gotms.append((m["got"] - s) * 1000)
        w = wd = 0.0
        for a, b in waits.get(main, []):
            lo, hi = max(a, s), min(b, e)
            if hi <= lo: continue
            w += hi - lo
            for c, f in iv:
                x, y = max(lo, c), min(hi, f)
                if y > x: wd += y - x
        blk.append(w * 1000); blkdb.append(min(wd, w) * 1000); blkother.append((w - min(wd, w)) * 1000)
        wsends.append(sum(1 for t, pid, snd, http, _ in other if snd and not http and s <= t < upto))
    print(f"  messages={n} request ms median={med(reqms):.2f} (to delivery {med(gotms):.2f}), under trace")
    print(f"  mysql round trips per message: median={med(trips)} mean={sum(trips) / n:.2f}; of them started before the HTTP answer mean={sum(inreq) / n:.2f}")
    print(f"  in the request: most statements in flight at once median={med(depth)} max={max(depth)}; time with any in flight ms median={med(union):.2f}; sum of their times ms median={med(total):.2f}")
    print(f"  main thread blocked in the request ms median={med(blk):.2f}: with a statement in flight {med(blkdb):.2f}, with none {med(blkother):.2f}")
    print(f"  other-socket send calls per message (not mysql, not HTTP) mean={sum(wsends) / n:.2f}")
    allx = [x for xs in per.values() for x in xs]
    nparams = sum(len(x[7]) for x in allx if x[7] is not None)
    unknown = sum(1 for x in allx if x[7] is None and x[0] not in ("PREPARE",) and not x[0].startswith(("QUERY", "COMMAND")))
    print(f"  per message: statements={len(allx) / n:.2f} parameters={nparams / n:.1f} request-bytes={sum(x[4] for x in allx) / n:.0f} response-bytes={sum(x[5] for x in allx) / n:.0f} executes-with-unknown-parameters={unknown}")
    print(f"  main thread not blocked in poll/epoll in the request ms median={med([r - b for r, b in zip(reqms, blk)]):.2f}")
    for sql, xs in sorted(per.items(), key=lambda kv: -len(kv[1])):
        line = f"  STMT per-msg={len(xs) / n:.2f} send-calls={med([x[6] for x in xs])} req-bytes={med([x[4] for x in xs]):.0f} resp-bytes={med([x[5] for x in xs]):.0f} to-first-byte-ms={med([(x[2] - x[1]) * 1000 for x in xs]):.2f} to-last-ms={med([(x[3] - x[1]) * 1000 for x in xs]):.2f} :: {' '.join(sql.split())[:230]}"
        print(line)
        shapes = collections.Counter(tuple(t for t, _ in x[7]) for x in xs if x[7] is not None)
        if shapes:
            shape, k = shapes.most_common(1)[0]
            rows = [x[7] for x in xs if x[7] is not None and tuple(t for t, _ in x[7]) == shape]
            cnt = collections.Counter(shape)
            print(f"    PARAMS n={len(shape)} types={dict(cnt)} shapes-seen={len(shapes)} value bytes by type: " + " ".join(f"{t}={sum(z for r in rows for u, z in r if u == t) / len(rows):.0f}" for t in cnt))
            if len(shape) <= 60:
                print("    EACH " + " ".join(f"{t}:{med([r[i][1] for r in rows]):.0f}" for i, t in enumerate(shape)))

for arm in ("plain", "node"):
    analyse(arm, sys.argv[1])
