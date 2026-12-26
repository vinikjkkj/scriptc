/* lab/dynmysql: print every message the RECV 1:1 listener gets (LOSS=1). argv[2] = bench dir. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const f = join(process.argv[2], 'messaging.bench.ts')
let t = readFileSync(f, 'utf8')
const re = /const listener: WaClientEventMap\['message'\] = \(\) => \{\n(\s*)received \+= 1\n/
if (!re.test(t)) { console.error('lossids: recv 1:1 listener not found'); process.exit(4) }
t = t.replace(re, (_m, ind) => `const listener: WaClientEventMap['message'] = (event) => {\n${ind}received += 1\n${ind}process.stderr.write('RECV1 ' + String(event.key.remoteJid) + ' ' + String(event.key.id) + '\\n')\n`)
writeFileSync(f, t)
console.log('lossids applied')
