// lab/wsagent: ladder-leanpeers.mjs <benchDir>: with ZAPO_BENCH_LEAN_PEERS=1 at run time the bench drops the peer handles it built and only
// keeps (the designated sender of each group stays). For the send scenarios only; the receive ones use them.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const f = join(process.argv[2], 'server-rpc.ts')
let t = readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
const once = (from, to) => {
  if (t.split(from).length !== 2) { console.error(`ladder-leanpeers: ${from} not exactly once`); process.exit(4) }
  t = t.replace(from, to)
}
once('out.push({ userJid, devices })', "out.push({ userJid, devices: process.env.ZAPO_BENCH_LEAN_PEERS === '1' ? [] : devices })")
once('members: memberHandles,', "members: process.env.ZAPO_BENCH_LEAN_PEERS === '1' ? [] : memberHandles,")
writeFileSync(f, t)
console.log('ladder-leanpeers: applied')
