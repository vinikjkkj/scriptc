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
       '    if (%(pending)s > qhw) { qhw = %(pending)s; fprintf(stderr, "QUEUEHW hw=%%.0f limit=%%.0f\\n", qhw, %(limit)s); }\n'
       '    if (%(pending)s >= %(limit)s) fprintf(stderr, "QUEUEHW FULL pending=%%.0f limit=%%.0f\\n", %(pending)s, %(limit)s);\n'
       '  }\n') % {'this': this, 'limit': limit, 'pending': pending}
s = s[:m.end()] + add + s[m.end():]
open(f, 'w', encoding='utf-8').write('#include <stdio.h>\n#include <stdlib.h>\n' + s)

f, head = cfile(r'^ScrPromise \*\s*sc_as__\w*WaComms_closeSocketAndResume\([^\n]*\{[^\n]*\n')
s = open(f, encoding='utf-8').read().replace(head, head + '  fprintf(stderr, "QUEUEHW closeSocketAndResume\\n");\n', 1)
open(f, 'w', encoding='utf-8').write('#include <stdio.h>\n' + s)

src = os.environ['TREE'] + '/src/'
q = src + 'infra/perf/BoundedTaskQueue.ts'
edit(q, 'export class BoundedTaskQueue {', 'let qhw = -1\n\nexport class BoundedTaskQueue {')
edit(q, '        if (this.pending() >= this.maxQueueSize) {', '''        let limit = this.maxQueueSize
        if (this.maxConcurrency === 8 && this.maxQueueSize === 4096) {
            limit = Number(process.env.QUEUEMAX || limit)
            const n = this.pending()
            if (n > qhw) {
                qhw = n
                process.stderr.write(`QUEUEHW hw=${n} limit=${limit}\\n`)
            }
            if (n >= limit) process.stderr.write(`QUEUEHW FULL pending=${n} limit=${limit}\\n`)
        }
        if (this.pending() >= limit) {''')
edit(src + 'transport/WaComms.ts', 'public async closeSocketAndResume(): Promise<void> {', "public async closeSocketAndResume(): Promise<void> {\n        process.stderr.write('QUEUEHW closeSocketAndResume\\n')")
print('queuehw: patched both lanes')
