// ladder-drop.mjs <tree> (LAB): the planted dropped write, in the Node arm's redis contact store: with LAB_DROP the first contact to pass 200 writes stops being written there
import { existsSync, readFileSync, readdirSync, writeFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
const tree = process.argv[2], roots = [join(tree, 'packages/store-redis')]
const found = []
const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.name === 'node_modules') continue; const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (/^contact\.store\.(ts|js)$/.test(e.name)) found.push(p) } }
for (const r of roots) if (existsSync(r)) walk(realpathSync(r))
let n = 0
for (const p of found) {
  const s = readFileSync(p, 'utf8')
  if (s.includes('__labDrop')) { n++; continue }
  const t = s.replace(/(\basync upsert\(record[^)]*\)[^{\n]*\{)/, (m) => `${m} if (process.env.LAB_DROP) { const d = ((globalThis as any).__labDrop ??= { jid: null, n: {} }); const c = (d.n[record.jid] = (d.n[record.jid] ?? 0) + 1); if (c > 200) d.jid ??= record.jid; if (record.jid === d.jid) { (await import('node:fs')).writeFileSync(process.env.BENCH_WORK + '/drop-active', '1'); return } }`)
  if (t === s) continue
  writeFileSync(p, p.endsWith('.js') ? t.replace('(globalThis as any)', 'globalThis') : t); n++
}
if (!n) { console.error('ladder-drop: nothing patched'); process.exit(6) }
console.log(`ladder-drop: ${n} files`)
