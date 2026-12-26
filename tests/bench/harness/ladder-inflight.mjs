// ladder-inflight.mjs <benchdir> (lab): ZAPO_BENCH_INFLIGHT=N caps the sends in flight of the two SEND scenarios (unset: unchanged, all at once);
// with SMAPS_IDLE_S set the client stays connected and idle that long before it disconnects, after printing IDLE-BEGIN.
import { readFileSync, writeFileSync } from 'node:fs'
const f = process.argv[2] + '/messaging.bench.ts'
let t = readFileSync(f, 'utf8')
let n = 0
t = t.replace(/(promises\[i\] = [\s\S]*?\}\)\n)(\s*)(\}\n\s*await Promise\.all\(promises\))/g, (m, a, ind, c) => { n++; return a + ind + '    if (BENCH_INFLIGHT > 0 && (i + 1) % BENCH_INFLIGHT === 0) await Promise.all(promises.slice(i + 1 - BENCH_INFLIGHT, i + 1))\n' + ind + c })
if (n !== 2) throw new Error('ladder-inflight: expected 2 send loops, found ' + n)
let k = 0
t = t.replace(/^([ \t]*)(await (?:fixture\.)?client\.disconnect\(\))/gm, (m, ind, call) => { k++; return ind + "if (BENCH_IDLE_S > 0) { console.log('IDLE-BEGIN'); await new Promise<void>((done) => setTimeout(done, BENCH_IDLE_S * 1000)) }\n" + ind + call })
if (k === 0) throw new Error('ladder-inflight: no disconnect found')
t = t.replace(/^function readScenarioFilter/m, "const BENCH_INFLIGHT = Number(process.env.ZAPO_BENCH_INFLIGHT ?? '0')\nconst BENCH_IDLE_S = Number(process.env.SMAPS_IDLE_S ?? '0')\n\nfunction readScenarioFilter")
writeFileSync(f, t)
console.log('ladder-inflight: ' + n + ' loops, ' + k + ' idle points')
