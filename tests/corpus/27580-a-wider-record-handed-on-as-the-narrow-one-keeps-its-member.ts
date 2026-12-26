// A record type with one more required member handed on as the narrower one is the same object: every own-key surface still shows the
// member on the values that have it and only on those (the narrower literals leave the slot absent).
interface Mutation { readonly collection: string; readonly version: number; readonly index: string }
type Patch = Mutation & { operationCode: number }
function snapshot(): Mutation[] {
  const out: Mutation[] = []
  out.push({ collection: 'snap', version: 1, index: 'a' })
  return out
}
function patch(): Patch[] {
  const out: Patch[] = []
  out.push({ collection: 'patch', version: 2, index: 'b', operationCode: 0 })
  return out
}
let kept: Patch[] = []
function apply(): Mutation[] {
  const d = patch()
  kept = d
  console.log(d[0]!.operationCode)
  return d
}
async function main(): Promise<void> {
  const all: Mutation[] = []
  all.push(...snapshot())
  const got = apply()
  all.push(...got)
  console.log(kept.length, got.length)
  // the array is shared too: a push and a field write through one name are seen through the other
  got.push({ collection: 'late', version: 3, index: 'c' })
  console.log(kept.length, got.length)
  ;(got[0] as { version: number }).version = 7
  console.log(kept[0]!.version, JSON.stringify(kept))
  for (const m of all) console.log('operationCode' in m, 'version' in m)
  for (const m of all) console.log(Object.hasOwn(m, 'operationCode'), Object.prototype.hasOwnProperty.call(m, 'index'), Object.hasOwn(m, 'nope'))
  for (const m of all) {
    const ks: string[] = []
    for (const k in m) ks.push(k)
    console.log(ks.join(), Object.values(m).length, Object.entries(m).length)
  }
  console.log(JSON.stringify(all))
  console.log(all)
  for (const m of all) console.log(Object.keys(m).join(), m.version)
  const u: unknown = { ok: true, result: all }
  console.log(JSON.stringify(u))
}
void main()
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
