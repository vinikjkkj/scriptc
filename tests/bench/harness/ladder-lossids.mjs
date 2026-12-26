/* lab/dynmysql: print every message the RECV 1:1 listener gets (LOSS=1). argv[2] = bench dir. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const f = join(process.argv[2], 'messaging.bench.ts')
let t = readFileSync(f, 'utf8')
const re = /const listener: WaClientEventMap\['message'\] = \(\) => \{\n(\s*)received \+= 1\n/
if (!re.test(t)) { console.error('lossids: recv 1:1 listener not found'); process.exit(4) }
const distinct = process.env.LOSS_DISTINCT === '1'
const skip = distinct ? 'return' : ''
t = t.replace(re, (_m, ind) => `const seen1 = new Set<string>()\n${ind.slice(4)}const listener: WaClientEventMap['message'] = (event) => {\n` +
    `${ind}const k1 = String(event.key.remoteJid) + ' ' + String(event.key.id)\n` +
    `${ind}process.stderr.write('RECV1 ' + k1 + '\\n')\n` +
    (process.env.LOSS_PLANTDUP === '1' ? `${ind}if (received === 0) seen1.add(k1) // planted control: must print one DUP1\n` : '') +
    `${ind}if (seen1.has(k1)) {\n${ind}    process.stderr.write('DUP1 ' + k1 + '\\n')\n${ind}    ${skip}\n${ind}} else seen1.add(k1)\n` +
    `${ind}received += 1\n`)
const reGroup = /if \(event\.message\?\.conversation\?\.startsWith\('bench grecv'\)\) \{\n(\s*)received \+= 1\n/
if (!reGroup.test(t)) { console.error('lossids: recv group listener not found'); process.exit(4) }
t = t.replace(reGroup, (_m, ind) => `if (event.message?.conversation?.startsWith('bench grecv')) {\n` +
    `${ind}const kg = String(event.key.remoteJid) + ' ' + String(event.key.participant) + ' ' + String(event.key.id)\n` +
    `${ind}if (seenGroup.has(kg)) {\n${ind}    process.stderr.write('DUPG ' + kg + '\\n')\n${ind}    ${skip}\n${ind}} else seenGroup.add(kg)\n` +
    `${ind}received += 1\n`)
const groupDecl = /\n(\s*)const done = new Promise<void>\(\(resolve\) => \{\n(\s*)const listener: WaClientEventMap\['message'\] = \(event\) => \{\n(\s*)if \(event\.message\?\.conversation\?\.startsWith\('bench grecv'\)\)/
if (!groupDecl.test(t)) { console.error('lossids: recv group promise not found'); process.exit(4) }
t = t.replace(groupDecl, (m, ind) => `\n${ind}const seenGroup = new Set<string>()${m}`)
writeFileSync(f, t)
console.log(`lossids applied distinct=${distinct}`)
