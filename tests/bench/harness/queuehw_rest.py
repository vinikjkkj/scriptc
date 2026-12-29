# lab/cpucore: LABPATCH=queuehw.py: print the high-water mark of zapo's inbound frame queue (max 4096, concurrency 8) in both lanes, when it
# is full, and when the socket is closed for resume. QUEUEMAX lowers the limit (positive control). Compiled lane: the kept C; Node: the
# runner's copy of the zapo tree, which the compiled build does not read.
import glob, os, re, sys

def edit(path, old, new, count=1):
    s = open(path, encoding='utf-8', newline='').read()
    n = s.count(old)
    if n != count:
        sys.exit('queuehw: %s: expected %d of %r, found %d' % (path, count, old, n))
    open(path, 'w', encoding='utf-8', newline='').write(s.replace(old, new))

def cfile(pattern):
    for f in glob.glob(sys.argv[1] + '/*.c'):
        m = re.search(pattern, open(f, encoding='utf-8').read(), re.M)
        if m:
            return f, m.group(0)
    sys.exit('queuehw: no definition matches ' + pattern)


if sys.argv[2] == 'js':
    d = sys.argv[1]
    NOWJS = "Number(process.hrtime.bigint() / 1000000n)"
    q = d + '/infra/perf/BoundedTaskQueue.js'
    edit(q, 'class BoundedTaskQueue {', 'let qhw = -1\nclass BoundedTaskQueue {')
    edit(q, '        if (this.pending() >= this.maxQueueSize) {', """        if (this.maxConcurrency === 8 && this.maxQueueSize === 4096) {
            const n = this.pending()
            if (n > qhw) { qhw = n; process.stderr.write(`QUEUEHW hw=${n} limit=4096 t=${%s}\\n`) }
            if (n >= 4096) process.stderr.write(`QUEUEHW FULL pending=${n} limit=4096 t=${%s}\\n`)
        }
        if (this.pending() >= this.maxQueueSize) {""" % (NOWJS, NOWJS))
    edit(d + '/transport/WaComms.js', 'async closeSocketAndResume() {', "async closeSocketAndResume() {\n        process.stderr.write(`QUEUEHW closeSocketAndResume t=${%s}\\n`)" % NOWJS)
    print('queuehw: patched the node package')
    sys.exit(0)
NOW = '#include <time.h>\nstatic double qhw_now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }\n'
f, head = cfile(r'^ScrPromise \* sc_f__\w*BoundedTaskQueue_enqueue\w*\([^\n]*\{[^\n]*\n')
s = open(f, encoding='utf-8').read()
print('queuehw: head ' + head.strip())
this = re.search(r'\(\s*[^(),]*?(\w+)\s*,', head).group(1)
pm = re.search(r'^double\s*(sc_f__\w*BoundedTaskQueue_pending\w*)\(([^\n;{]*?)\b\w+\)\s*\{', s, re.M)
if not pm:
    body = s[s.index(head):s.index(head) + 3000]
    sys.exit('queuehw: no pending definition in the unit; enqueue is:\n' + body)
proto = 'double %s(%sself);\n' % (pm.group(1), pm.group(2))
add = ('  if (%(this)s->sc_fld_maxConcurrency == 8 && %(this)s->sc_fld_maxQueueSize == 4096) {\n'
       '    static double qhw = -1; double n = %(fn)s(%(this)s);\n'
       '    if (n > qhw) { qhw = n; fprintf(stderr, "QUEUEHW hw=%%.0f limit=4096 t=%%.0f\\n", qhw, qhw_now()); }\n'
       '    if (n >= 4096) fprintf(stderr, "QUEUEHW FULL pending=%%.0f limit=4096 t=%%.0f\\n", n, qhw_now());\n'
       '  }\n') % {'this': this, 'fn': pm.group(1)}
s = s.replace(head, proto + head + add, 1)
open(f, 'w', encoding='utf-8').write('#include <stdio.h>\n#include <stdlib.h>\n' + NOW + s)

f, head = cfile(r'^ScrPromise \*\s*sc_as__\w*WaComms_closeSocketAndResume\([^\n]*\{[^\n]*\n')
s = open(f, encoding='utf-8').read()
s = s.replace(head, head + '  fprintf(stderr, "QUEUEHW closeSocketAndResume t=%.0f\\n", qhw_now());\n', 1)
open(f, 'w', encoding='utf-8').write(s if 'qhw_now(void)' in s else '#include <stdio.h>\n' + NOW + s)

print('queuehw: patched the kept C')
