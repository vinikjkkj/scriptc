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
  console.log(JSON.stringify(all))
  console.log(all)
  for (const m of all) console.log(Object.keys(m).join(), m.version)
  const u: unknown = { ok: true, result: all }
  console.log(JSON.stringify(u))
}
void main()
