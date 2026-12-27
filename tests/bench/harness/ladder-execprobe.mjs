// ladder-execprobe.mjs <bench-dir> (LAB, after ladder-inflight): at the idle window, say whether each pipeline of 100+ commands has had its exec()
// resolved and how many of its replies are parsed, 5 s and 30 s in. Redis only (other stores: the window just gets longer).
import { readFileSync, writeFileSync } from 'node:fs'
const dir = process.argv[2]
const rep = (file, a, b, n) => {
  let t = readFileSync(file, 'utf8')
  const got = t.split(a).length - 1
  if (got !== n) { console.error(`ladder-execprobe: ${file}: expected ${n} of ${JSON.stringify(a)}, found ${got}`); process.exit(5) }
  writeFileSync(file, t.split(a).join(b))
}
const bench = `${dir}/messaging.bench.ts`
rep(bench, "setTimeout(r, 10000))\n    console.log('@@IDLE", "setTimeout(r, 5000))\n    labExecReport('at5')\n    await new Promise<void>((r) => setTimeout(r, 25000))\n    labExecReport('at30')\n    await new Promise<void>((r) => setTimeout(r, 5000))\n    console.log('@@IDLE", 2)
rep(bench, '// ─── Scenarios ', "import { labExecReport } from './_store-factory'\n\n// ─── Scenarios ", 1)
const store = `${dir}/_store-factory.ts`
writeFileSync(store, readFileSync(store, 'utf8') + `
const labPipes: any[] = []
export function labExecReport(tag: string): void {
    if (labPipes.length === 0) console.log('LABEXEC ' + tag + ' none')
    for (const r of labPipes) {
        let k = 0
        if (r.q !== null) for (const c of r.q) if (c.isResolved) k++
        console.log('LABEXEC ' + tag + ' n=' + r.n + ' exec_called_ms_ago=' + (Date.now() - r.t) + ' exec_resolved_after_ms=' + r.done + ' replies=' + (r.q !== null ? k : r.n))
    }
}
`)
if (dir.endsWith('-redis')) {
  rep(store, '    const backend = createRedisStore({\n        redis: rawClient,', `    const labClient = rawClient as unknown as { pipeline: (a?: any) => any }
    const labPipeline = labClient.pipeline.bind(rawClient)
    labClient.pipeline = (a?: any) => {
        const p: any = a === undefined ? labPipeline() : labPipeline(a)
        const exec = p.exec.bind(p)
        p.exec = () => {
            const n: number = p.length
            if (n < 100) return exec()
            const rec: any = { n, t: Date.now(), q: p._queue.slice(), done: -1 }
            labPipes.push(rec)
            return exec().then((out: any) => {
                rec.done = Date.now() - rec.t
                rec.q = null
                console.log('LABEXEC resolved n=' + n + ' after_ms=' + rec.done)
                return out
            })
        }
        return p
    }
    const backend = createRedisStore({
        redis: rawClient,`, 1)
}
console.log('ladder-execprobe: applied')
