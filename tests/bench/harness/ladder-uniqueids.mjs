/* ladder-uniqueids.mjs: give every inbound message of the RECV scenarios its own id. FakePeer.nextId is registrationId (random, 14 bits) +
 * Date.now() + a per-peer counter, so with 1,000 peers two of them can emit one id in the same millisecond, and zapo's write-behind (keyed
 * `msg:<id>`) and tables (key session_id, message_id) then hold one row for both. Only server-process.ts changes (the Node process that
 * runs the fake server): it passes SendMessageOptions.id and, when BENCH_IDS_FILE is set, appends each id there (ids.mjs counts them).
 * The client under measurement is byte-identical and no package source is touched. argv[2] = bench dir. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const f = join(process.argv[2], 'server-process.ts')
let t = readFileSync(f, 'utf8')
function sub(re, to, what) {
    if (!re.test(t)) { console.error(`uniqueids: ${what} not found`); process.exit(4) }
    t = t.replace(re, to)
}
sub(/\.\.\.\(params\.id !== undefined \? \{ id: params\.id \} : \{\}\),/, () => 'id: params.id ?? benchId(),', '1:1 send')
sub(/await peer\.sendGroupConversation\(params\.groupJid, params\.text\)/,
    () => 'await peer.sendGroupConversation(params.groupJid, params.text, { id: benchId() })', 'group send')
sub(/\nasync function handlePeerSendConversation\(/,
    () => "\nlet benchIdSeq = 0\nfunction benchId(): string {\n    benchIdSeq += 1\n    const id = '3EB0' + benchIdSeq.toString(16).padStart(19, '0').toUpperCase()\n    if (process.env.BENCH_IDS_FILE) benchIdsAppend(process.env.BENCH_IDS_FILE, id + '\\n')\n    return id\n}\n\nasync function handlePeerSendConversation(", '1:1 handler')
writeFileSync(f, "import { appendFileSync as benchIdsAppend } from 'node:fs'\n" + t)
console.log('uniqueids applied: server-process.ts')
