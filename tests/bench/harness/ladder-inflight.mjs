// lab/cpucore: ladder-inflight.mjs <benchDir>: send_1to1 and send_group keep at most INFLIGHT sends pending instead of starting all at once.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const f = join(process.argv[2], 'messaging.bench.ts')
const limit = Number(process.env.INFLIGHT)
if (!(limit > 0)) process.exit(4)
const t = readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
const re = /( +)const promises = new Array<Promise<unknown>>\(messages\)\n +for \(let i = 0; i < messages; i \+= 1\) \{\n +const (\w+) = (\w+)\[i % \w+\.length\]\n +promises\[i\] = (client\.message\.send\([\s\S]*?\n +\}\))\n +\}\n +await Promise\.all\(promises\)/g
let n = 0
const out = t.replace(re, (_m, pad, one, many, send) => {
  n += 1
  return [
    `let next = 0`,
    `let flying = 0`,
    `let flyingMax = 0`,
    `const worker = async (): Promise<void> => {`,
    `    while (next < messages) {`,
    `        const i = next`,
    `        next += 1`,
    `        const ${one} = ${many}[i % ${many}.length]`,
    `        flying += 1`,
    `        if (flying > flyingMax) flyingMax = flying`,
    `        await ${send}`,
    `        flying -= 1`,
    `    }`,
    `}`,
    `const workers: Promise<void>[] = []`,
    `for (let w = 0; w < ${limit}; w += 1) workers.push(worker())`,
    `await Promise.all(workers)`,
    `console.error('INFLIGHT send messages=' + messages + ' max=' + flyingMax)`,
  ].map((l) => pad + l).join('\n')
})
if (n !== 2) { console.error(`ladder-inflight: expected 2 send loops, found ${n}`); process.exit(4) }
// the peers' pushes are capped too: at most `limit` pushed and not yet received by the client
function capRecv(src, fnName, sendRe) {
  const a = src.indexOf(`async function ${fnName}(`)
  const b = src.indexOf('\nasync function ', a + 1) > 0 ? src.indexOf('\nasync function ', a + 1) : src.indexOf('\nfunction ', a + 1)
  if (a < 0 || b < 0) { console.error(`ladder-inflight: ${fnName} not found`); process.exit(4) }
  let seg = src.slice(a, b)
  const once = (re, to) => {
    if ((seg.match(new RegExp(re.source, 'g')) ?? []).length !== 1) { console.error(`ladder-inflight: ${fnName}: ${re} not exactly once`); process.exit(4) }
    seg = seg.replace(re, to)
  }
  once(/( +)let received = 0\n/, (m, pad) => `${m}${pad}let pushed = 0\n${pad}let flyingMax = 0\n${pad}const waiters: (() => void)[] = []\n`)
  once(/( +)received \+= 1\n/, (m, pad) => `${m}${pad}const waiter = waiters.shift()\n${pad}if (waiter) waiter()\n`)
  once(sendRe, (m, pad) => `${pad}while (pushed - received >= ${limit}) await new Promise<void>((r) => { waiters.push(r) })\n${pad}pushed += 1\n${pad}if (pushed - received > flyingMax) { flyingMax = pushed - received; console.error('INFLIGHT recv ' + '${fnName}' + ' max=' + flyingMax) }\n${m}`)
  return src.slice(0, a) + seg + src.slice(b)
}
let capped = capRecv(out, 'scenarioRecv1to1', /( +)await sender\.sendConversation\(/)
capped = capRecv(capped, 'scenarioRecvGroup', /( +)await group\.designatedSender\.sendGroupConversation\(\n +group\.groupJid,\n +`bench grecv/)
writeFileSync(f, capped)
console.log(`ladder-inflight: ${n} send loops and 2 receive scenarios limited to ${limit} in flight`)
