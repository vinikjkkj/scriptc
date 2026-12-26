/* ladder-recvtime.mjs (lab/cpucore, DELAY=1): the RECV 1:1 listener prints "RECVT <message id> <ms since epoch>". argv[2] = bench dir. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const f = join(process.argv[2], 'messaging.bench.ts')
let t = readFileSync(f, 'utf8')
const re = /const listener: WaClientEventMap\['message'\] = \(\) => \{\n(\s*)received \+= 1\n/
if (!re.test(t)) { console.error('recvtime: recv 1:1 listener not found'); process.exit(4) }
t = t.replace(re, (_m, ind) => `const listener: WaClientEventMap['message'] = (event) => {\n${ind}process.stderr.write('RECVT ' + String(event.key.id) + ' ' + String(Date.now()) + '\\n')\n${ind}received += 1\n`)
writeFileSync(f, t)
console.log('recvtime applied')

/* the frame handler queue (concurrency 8 in zapo): one line per task start and end, in the fetched tree of this throwaway job */
const q = join(process.argv[2], '../../../src/infra/perf/BoundedTaskQueue.ts')
let s = readFileSync(q, 'utf8')
const start = '            this.running++\n'
const end = '        this.running--\n'
if (s.split(start).length !== 2 || s.split(end).length !== 2) { console.error('recvtime: BoundedTaskQueue anchors not found'); process.exit(4) }
s = s.replace(start, start + "            process.stderr.write('BTQ s ' + String(this.maxConcurrency) + ' ' + String(this.running) + ' ' + String(this.queue.length - this.head) + ' ' + String(Date.now()) + '\\n')\n")
s = s.replace(end, end + "        process.stderr.write('BTQ e ' + String(this.maxConcurrency) + ' ' + String(this.running) + ' ' + String(this.queue.length - this.head) + ' ' + String(Date.now()) + '\\n')\n")
writeFileSync(q, s)
console.log('queue trace applied')
