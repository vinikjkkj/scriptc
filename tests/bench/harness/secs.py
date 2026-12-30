# secs.py <a> <b> (LAB): are the loaded sections of two binaries the same bytes, build id aside
import hashlib, re, subprocess, sys
def loaded(path):
    data, out = open(path, "rb").read(), {}
    for line in subprocess.run(["readelf", "-SW", path], capture_output=True, text=True, check=True).stdout.splitlines():
        m = re.match(r"^\s*\[\s*\d+\]\s+(\S+)\s+(\S+)\s+[0-9a-f]+\s+([0-9a-f]+)\s+([0-9a-f]+)\s+[0-9a-f]+\s+([A-Za-z]*)\s", line)
        if m and "A" in m[5] and m[2] != "NOBITS" and m[1] != ".note.gnu.build-id":
            at = int(m[3], 16)
            out[m[1]] = hashlib.sha256(data[at:at + int(m[4], 16)]).hexdigest()[:16]
    assert ".text" in out
    return out
a, b = loaded(sys.argv[1]), loaded(sys.argv[2])
bad = sorted(k for k in a.keys() | b.keys() if a.get(k) != b.get(k))
print(f"SECTIONS {'SAME' if not bad else 'DIFF'} count={len(a)} text={a['.text']} differ={bad}")
sys.exit(1 if bad else 0)
