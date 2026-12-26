/* lab/dynmysql: give every inbound message of the RECV scenarios its own id. The fake server's FakePeer.nextId is registrationId (random,
 * 14 bits) + Date.now() + a per-peer counter, so with 1,000 peers two of them can emit one id in the same millisecond, and zapo's write-behind,
 * keyed by `msg:<id>`, then stores one row for both. Only the bench script changes: it passes SendMessageOptions.id, no package source is touched.
 * ZAPO_BENCH_COLLIDE=1 (read by the running program) is the positive control: contacts 5 and 6 get one id. argv[2] = bench dir. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const f = join(process.argv[2], 'messaging.bench.ts')
let t = readFileSync(f, 'utf8')
function sub(re, to, what) {
    if (!re.test(t)) { console.error(`uniqueids: ${what} not found`); process.exit(4) }
    t = t.replace(re, to)
}
sub(/sendConversation\(text: string\): Promise<void>\n(\s*)sendGroupConversation\(groupJid: string, text: string\): Promise<void>/,
    (_m, ind) => `sendConversation(text: string, options?: { id: string }): Promise<void>\n${ind}sendGroupConversation(groupJid: string, text: string, options?: { id: string }): Promise<void>`, 'PeerHandle')
sub(/await sender\.sendConversation\(`bench recv \$\{contactIdx\}-\$\{n\}`\)/,
    () => "await sender.sendConversation(`bench recv ${contactIdx}-${n}`, {\n                        id: benchCollide && n === 0 && (contactIdx === 5 || contactIdx === 6) ? '3EB0C0111DE' : benchId()\n                    })", 'recv 1:1 send')
sub(/`warmup-recv \$\{g\}`\n/, () => '`warmup-recv ${g}`,\n                { id: benchId() }\n', 'group warmup send')
sub(/`bench grecv \$\{groupIdx\}-\$\{n\}`\n/, () => '`bench grecv ${groupIdx}-${n}`,\n                    { id: benchId() }\n', 'group send')
sub(/\n\/\/ ─── Abstract fixture interfaces/, (m) => `\nlet benchIdSeq = 0\nconst benchCollide = process.env.ZAPO_BENCH_COLLIDE === '1'\nfunction benchId(): string {\n    benchIdSeq += 1\n    return '3EB0' + benchIdSeq.toString(16).padStart(19, '0').toUpperCase()\n}\n${m}`, 'interfaces header')
writeFileSync(f, t)
console.log('uniqueids applied')
