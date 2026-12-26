import bisect, re, sys

syms = [line.split() for line in open(sys.argv[1]) if len(line.split()) == 3]
addrs = [int(s[0], 16) for s in syms]
probe = next(int(s[0], 16) for s in syms if s[2] == "scr_active_resources")
base = 0


def name(value):
    if value in ("(nil)", "0x0"):
        return "-"
    at = int(value, 16) - base + probe
    i = bisect.bisect_right(addrs, at) - 1
    if i < 0 or at - addrs[i] > 0x400000:
        return value
    return syms[i][2] + ("+0x%x" % (at - addrs[i]) if at != addrs[i] else "")


for line in open(sys.argv[2], errors="replace"):
    if line.startswith("PROBE "):
        base = int(re.search(r"base=(\S+)", line).group(1), 16)
        print(line.strip())
    elif line.startswith("TIMER "):
        print(re.sub(r"(fn|cap0)=(\S+)", lambda m: m.group(1) + "=" + name(m.group(2)), line.strip()))
