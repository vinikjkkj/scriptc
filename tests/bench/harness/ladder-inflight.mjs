/* ladder-inflight.mjs (LAB): a bound on the sends in flight (ZAPO_BENCH_INFLIGHT, 0 = the pristine all-at-once) and two idle windows, before the
 * first scenario and after the last, so RSS and live heap can be read connected and idle. Patches the COPY of the bench only. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const file = join(process.argv[2], 'messaging.bench.ts')
let t = readFileSync(file, 'utf8')
const rep = (a, b, n) => {
  const got = t.split(a).length - 1
  if (got !== n) { console.error(`ladder-inflight: expected ${n} of ${JSON.stringify(a)}, found ${got}`); process.exit(5) }
  t = t.split(a).join(b)
}
rep('// ─── Scenarios ', "const INFLIGHT = Number(process.env.ZAPO_BENCH_INFLIGHT ?? '0')\n\n// ─── Scenarios ", 1)
// the two send scenarios: a batch of INFLIGHT, then wait for it
rep('            })\n        }\n        await Promise.all(promises)\n', '            })\n            if (INFLIGHT > 0 && (i + 1) % INFLIGHT === 0) await Promise.all(promises.slice(i + 1 - INFLIGHT, i + 1))\n        }\n        await Promise.all(promises)\n', 2)
// the receive chains: a peer holds back while INFLIGHT messages are unprocessed
rep('        let received = 0\n        let sent = 0\n', '        let received = 0\n        let sent = 0\n        let issued = 0\n', 1)
rep('                    await sender.sendConversation(', '                    while (INFLIGHT > 0 && issued - received >= INFLIGHT) await new Promise<void>((r) => setTimeout(r, 1))\n                    issued += 1\n                    await sender.sendConversation(', 1)
rep('        const groupSendChains = groups.map(', '        let issued = 0\n        const groupSendChains = groups.map(', 1)
rep('                await group.designatedSender.sendGroupConversation(\n', '                while (INFLIGHT > 0 && issued - received >= INFLIGHT) await new Promise<void>((r) => setTimeout(r, 1))\n                issued += 1\n                await group.designatedSender.sendGroupConversation(\n', 1)
// idle windows: before the first scenario, after the 1:1 pair and after the group pair; then the same burst again with the same two windows
const idle = (tag) => `    console.log('@@IDLE ${tag} begin')\n    await new Promise<void>((r) => setTimeout(r, 10000))\n    console.log('@@IDLE ${tag} end')\n`
const head = "    if (config.scenarios.has('send_1to1')) {\n        await runOne(", tail = "scenarioRecvGroup(client, groups, config.messages))\n    }\n"
const i0 = t.indexOf(head), i2 = t.indexOf(tail) + tail.length, i1 = t.indexOf("    if (config.scenarios.has('send_group'))", i0)
if (i0 < 0 || i1 <= i0 || i2 <= i1 || t.indexOf(head, i0 + 1) >= 0) { console.error(`ladder-inflight: scenario block not found (${i0} ${i1} ${i2})`); process.exit(5) }
const one = t.slice(i0, i1), grp = t.slice(i1, i2)
t = t.slice(0, i0) + idle('before') + one + idle('one1') + grp + idle('grp1') + one + idle('one2') + grp + idle('grp2') + t.slice(i2)
writeFileSync(file, t)
// MAILBOX=1: messages, threads and contacts kept in memory (createStore's default is none), and received texts of about 100 characters
if (process.env.MAILBOX === '1') {
  const sub = (f, x, y) => { const s = readFileSync(f, 'utf8'); if (s.split(x).length !== 2) { console.error(`ladder-mailbox: expected one ${JSON.stringify(x)} in ${f}`); process.exit(5) } writeFileSync(f, s.replace(x, y)) }
  sub(join(process.argv[2], '_store-factory.ts'), 'memory: { limits: { signalPreKeys: 16_384 } }', "backends: {},\n        providers: { auth: 'memory', signal: 'memory', preKey: 'memory', session: 'memory', identity: 'memory', senderKey: 'memory', appState: 'memory', messages: 'memory', threads: 'memory', contacts: 'memory', privacyToken: 'memory' },\n        memory: { limits: { signalPreKeys: 16_384 } }")
  sub(file, '`bench recv ${contactIdx}-${n}`', "`bench recv ${contactIdx}-${n} ${'x'.repeat(84)}`")
  console.log('ladder-mailbox: applied')
}
console.log('ladder-inflight: applied')
