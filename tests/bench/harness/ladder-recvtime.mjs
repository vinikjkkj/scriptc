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
