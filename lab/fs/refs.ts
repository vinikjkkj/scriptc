// the same for members that are strings and objects, through an array handed on whole
interface Row { readonly id: number }
type Full = Row & { name: string; meta: { n: number } }
function stored(): Row[] {
  const full: Full[] = [{ id: 1, name: 'kept', meta: { n: 2 } }]
  return full
}
const rows: Row[] = []
rows.push({ id: 0 })
rows.push(...stored())
console.log(JSON.stringify(rows))
console.log(rows)
for (const r of rows) console.log(Object.keys(r).join(), 'name' in r, Object.hasOwn(r, 'meta'))
console.log(JSON.stringify(stored()), stored()[0])
