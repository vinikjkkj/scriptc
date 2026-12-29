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
at = s.index(head)
m = re.compile(r'  double (sc_t\d+) = (sc_t\d+)->sc_fld_maxQueueSize;\n').search(s, at)
if not m or m.start() - at > 2000:
    sys.exit('queuehw: limit read not found in enqueue')
limit, this = m.group(1), m.group(2)
pending = re.compile(r'  double (sc_t\d+) = sc_f__\w*BoundedTaskQueue_pending\(').search(s, at).group(1)
add = ('  if (%(this)s->sc_fld_maxConcurrency == 8 && %(limit)s == 4096) {\n'
       '    static double qhw = -1; const char *e = getenv("QUEUEMAX"); if (e && *e) %(limit)s = atof(e);\n'
       '    if (%(pending)s > qhw) { qhw = %(pending)s; fprintf(stderr, "QUEUEHW hw=%%.0f limit=%%.0f t=%%.0f\\n", qhw, %(limit)s, qhw_now()); }\n'
       '    if (%(pending)s >= %(limit)s) fprintf(stderr, "QUEUEHW FULL pending=%%.0f limit=%%.0f t=%%.0f\\n", %(pending)s, %(limit)s, qhw_now());\n'
       '  }\n') % {'this': this, 'limit': limit, 'pending': pending}
s = s[:m.end()] + add + s[m.end():]
open(f, 'w', encoding='utf-8').write('#include <stdio.h>\n#include <stdlib.h>\n' + NOW + s)

f, head = cfile(r'^ScrPromise \*\s*sc_as__\w*WaComms_closeSocketAndResume\([^\n]*\{[^\n]*\n')
s = open(f, encoding='utf-8').read().replace(head, head + '  fprintf(stderr, "QUEUEHW closeSocketAndResume t=%.0f\\n", qhw_now());\n', 1)
open(f, 'w', encoding='utf-8').write('#include <stdio.h>\n' + NOW + s)

print('queuehw: patched the kept C')
