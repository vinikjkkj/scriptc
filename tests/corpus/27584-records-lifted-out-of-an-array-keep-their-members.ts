// An array of a wider record, returned or spread as the narrower one, holds the SAME records: every member survives and a write through the narrow name is seen.
interface Row { id: number }
type Full = Row & { a: string; b: string; c: string; meta: { n: number }; tags: string[] }
function stored(): Row[] { const l: Full[] = [{ id: 1, a: 'x', b: 'y', c: 'z', meta: { n: 1 }, tags: ["t"] }]; return l }
const rows: Row[] = [{ id: 0 }]
rows.push(...stored())
console.log(rows)
console.log(JSON.stringify(rows))
for (const r of rows) console.log(Object.keys(r).join(), r.id)
const got = stored()
;(got[0] as { id: number }).id = 9
console.log(JSON.stringify(got), got.length)
