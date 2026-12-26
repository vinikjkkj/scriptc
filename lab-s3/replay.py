# LAB: replay the recorded compiler commands with the program TU replaced by the patched one. usage: replay.py argv.jsonl orig.c new.c newbin
import json, os, subprocess, sys
log, orig, new, out = sys.argv[1:]
cmds = [json.loads(l)["argv"] for l in open(log, encoding="utf-8")]
hit = [c for c in cmds if any(os.path.basename(a) == os.path.basename(orig) for a in c)]
assert hit, "no command names " + orig
import shutil
last = max(i for i, c in enumerate(cmds) if "-o" in c and c[c.index("-o") + 1].endswith(os.path.basename(orig)[:-2] + ".exe"))
made = set()
for c in cmds[:last + 1]:
    if "-o" not in c: continue
    c = [new if os.path.basename(a) == os.path.basename(orig) else a for a in c]
    i = c.index("-o") + 1
    if c is not None and i - 1 >= 0 and "-c" not in c: c[i] = out
    d = os.path.dirname(os.path.abspath(c[i]))
    if not os.path.isdir(d): os.makedirs(d); made.add(d)
    r = subprocess.run(c, capture_output=True, text=True)
    if r.returncode: sys.exit(r.stderr[-3000:])
for d in made: shutil.rmtree(d, ignore_errors=True)
