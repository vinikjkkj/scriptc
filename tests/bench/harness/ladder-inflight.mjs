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
    `const worker = async (): Promise<void> => {`,
    `    while (next < messages) {`,
    `        const i = next`,
    `        next += 1`,
    `        const ${one} = ${many}[i % ${many}.length]`,
    `        await ${send}`,
    `    }`,
    `}`,
    `const workers: Promise<void>[] = []`,
    `for (let w = 0; w < ${limit}; w += 1) workers.push(worker())`,
    `await Promise.all(workers)`,
  ].map((l) => pad + l).join('\n')
})
if (n !== 2) { console.error(`ladder-inflight: expected 2 send loops, found ${n}`); process.exit(4) }
writeFileSync(f, out)
console.log(`ladder-inflight: ${n} send loops limited to ${limit} in flight`)
