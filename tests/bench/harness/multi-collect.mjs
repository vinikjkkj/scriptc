// multi-collect.mjs <dir> (LAB): per cell, medians and paired differences of the timed runs; then the counted runs, statement kinds ours beside Node
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
const files = []
const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p) : files.push(p) } }
walk(process.argv[2])
const R = [], C = []
for (const f of files) for (const l of readFileSync(f, 'utf8').split('\n')) {
  if (l.startsWith('R n=') && f.includes('many-res-time-')) R.push(Object.fromEntries(l.slice(2).split(' ').map((kv) => kv.split('='))))
  if (l.startsWith('C {')) C.push(JSON.parse(l.slice(2)))
}
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN }
const f2 = (a) => a.length ? `${med(a).toFixed(2)} [${Math.min(...a).toFixed(2)},${Math.max(...a).toFixed(2)}]` : '-'
const cells = ['1x5', '1x100', '20x1', '20x5']
console.log(`timed=${R.length} invalid=${R.filter((r) => r.valid !== '1').length} counted=${C.length}`)
for (const dir of ['send', 'recv']) for (const c of cells) for (const arm of ['shipped', 'node']) {
  const a = R.filter((r) => `${r.n}x${r.peers}` === c && r.dir === dir && r.arm === arm && r.valid === '1')
  const k = (n) => a.map((r) => +r[n])
  console.log(`CELL ${dir} ${c} ${arm} reps=${a.length} total-ms-msg ${f2(k('cpuMsg'))} | bg-ms-s ${f2(a.map((r) => +r.idleMsMin / 60))} after-ms-s ${f2(a.map((r) => +r.quietMsMin / 60))} | message-ms ${f2(a.map((r) => +r.cpuMsg - +r.idleMsMin / 60))} | minflt-msg ${f2(k('minfltMsg'))} | rss-traffic-kB ${f2(k('rssTraffic'))} peak ${f2(k('peak'))}`)
}
const perMsg = (o, n) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, [v[0] / n, v[1] / n]]))
for (const dir of ['send', 'recv']) for (const c of cells) {
  const get = (arm) => C.find((x) => `${x.n}x${x.peers}` === c && x.dir === dir && x.arm === arm)
  const o = get('shipped'), nd = get('node')
  if (!o || !nd) { console.log(`COUNT ${dir} ${c} MISSING`); continue }
  const A = perMsg(o.kinds, o.msgs), B = perMsg(nd.kinds, nd.msgs)
  const sum = (m, i) => Object.values(m).reduce((s, v) => s + v[i], 0)
  console.log(`COUNT ${dir} ${c} per message ours|node: statements ${sum(A, 0).toFixed(2)}|${sum(B, 0).toFixed(2)} rows ${sum(A, 1).toFixed(2)}|${sum(B, 1).toFixed(2)} bytes-sent ${(o.sentBytes / o.msgs).toFixed(0)}|${(nd.sentBytes / nd.msgs).toFixed(0)} bytes-received ${(o.receivedBytes / o.msgs).toFixed(0)}|${(nd.receivedBytes / nd.msgs).toFixed(0)} minflt ${(o.minflt / o.msgs).toFixed(0)}|${(nd.minflt / nd.msgs).toFixed(0)}`)
  console.log(`LINES ${dir} ${c} ours idle30s=${JSON.stringify(o.idleLines)} window240s=${JSON.stringify(o.winLines)} after60s=${JSON.stringify(o.quietLines)}`)
  for (const k of [...new Set([...Object.keys(A), ...Object.keys(B)])].sort()) {
    const x = A[k] ?? [0, 0], y = B[k] ?? [0, 0]
    console.log(`K ${dir} ${c} ${Math.abs(x[0] - y[0]) > 0.05 ? 'DIFF' : 'same'} n=${x[0].toFixed(2)}|${y[0].toFixed(2)} rows=${x[1].toFixed(2)}|${y[1].toFixed(2)} :: ${k}`)
  }
  for (const [k, v] of Object.entries(o.idleKinds)) console.log(`IDLEK ${dir} ${c} per-30s ours=${v[0]} node=${nd.idleKinds[k]?.[0] ?? 0} :: ${k}`)
}
