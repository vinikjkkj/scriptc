import { readFileSync } from 'node:fs'
let compared = 0
const maps = { unknown: new Map(), unplaced: new Map() }
for (const line of readFileSync(process.argv[2], 'utf8').split('\n')) {
  if (!line.startsWith('STATS ')) continue
  const s = JSON.parse(line.slice(6)); compared += s.compared
  for (const k in maps) for (const [site, n] of s[k]) maps[k].set(site, (maps[k].get(site) ?? 0) + n)
}
const total = (m) => [...m.values()].reduce((a, b) => a + b, 0)
console.log(`compared=${compared} unknown=${total(maps.unknown)} unplaced=${total(maps.unplaced)}`)
for (const k in maps) for (const [site, n] of [...maps[k]].sort((a, b) => b[1] - a[1])) console.log(k, n, site)
