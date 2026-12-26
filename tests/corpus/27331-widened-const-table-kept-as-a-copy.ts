// Each block uses the widened table in a way that could tell one object from a fresh record per read (identity, storing, passing, returning, writing,
// enumerating, capturing, spreading, a whole-value use, a source that is not a constant literal): the cast is converted whole, as before.
type E = { readonly code: number; readonly def: boolean | number }
type N = 'a' | 'b'
function show(e: E): number { return e.code }
function get_ret(k: N): E { return W_ret[k] }
const T_ok = { a: { code: 1, def: false }, b: { code: 2, def: 7 } }
const W_ok = T_ok as Readonly<Record<N, E>>
const T_eqId = { a: { code: 1, def: false }, b: { code: 2, def: 7 } }
const W_eqId = T_eqId as Readonly<Record<N, E>>
const T_storeArr = { a: { code: 1, def: false }, b: { code: 2, def: 7 } }
const W_storeArr = T_storeArr as Readonly<Record<N, E>>
const T_passArg = { a: { code: 1, def: false }, b: { code: 2, def: 7 } }
const W_passArg = T_passArg as Readonly<Record<N, E>>
const T_ret = { a: { code: 1, def: false }, b: { code: 2, def: 7 } }
const W_ret = T_ret as Readonly<Record<N, E>>
const T_writeRes = { a: { code: 1, def: false }, b: { code: 2, def: 7 } }
const W_writeRes = T_writeRes as Readonly<Record<N, E>>
const T_writeWide = { a: { code: 1, def: false }, b: { code: 2, def: 7 } }
const W_writeWide = T_writeWide as Readonly<Record<N, E>>
const T_keys = { a: { code: 1, def: false }, b: { code: 2, def: 7 } }
const W_keys = T_keys as Readonly<Record<N, E>>
const T_captured = { a: { code: 1, def: false }, b: { code: 2, def: 7 } }
const W_captured = T_captured as Readonly<Record<N, E>>
const T_spread = { a: { code: 1, def: false }, b: { code: 2, def: 7 } }
const W_spread = T_spread as Readonly<Record<N, E>>
const T_json = { a: { code: 1, def: false }, b: { code: 2, def: 7 } }
const W_json = T_json as Readonly<Record<N, E>>
const T_truthy = { a: { code: 1, def: false }, b: { code: 2, def: 7 } }
const W_truthy = T_truthy as Readonly<Record<N, E>>
const T_whole = { a: { code: 1, def: false }, b: { code: 2, def: 7 } }
const W_whole = T_whole as Readonly<Record<N, E>>
let T_letSrc = { a: { code: 1, def: false }, b: { code: 2, def: 7 } }
const W_letSrc = T_letSrc as Readonly<Record<N, E>>
function mk_built() { return { a: { code: 1, def: false }, b: { code: 2, def: 7 } } }
const T_built = mk_built()
const W_built = T_built as Readonly<Record<N, E>>
for (const k of ['a', 'b'] as N[]) {
  { console.log(String(W_ok[k].def), W_ok.a.code); const c = W_ok[k]; console.log(String(c.def)) }
  { const c = W_eqId[k]; console.log(c === c, c.code) }
  { const l: E[] = []; l.push(W_storeArr[k]); console.log(l.length) }
  { console.log(show(W_passArg[k])) }
  { console.log(get_ret(k).code) }
  { const c = W_writeRes[k] as { code: number }; c.code = 9; console.log(W_writeRes[k].code) }
  { (W_writeWide as Record<N, E>)[k] = { code: 5, def: 1 }; console.log(W_writeWide[k].code) }
  { console.log(Object.keys(W_keys).join(), W_keys[k].code) }
  { const c = W_captured[k]; const f = () => c.code; console.log(f()) }
  { console.log({ ...W_spread[k] }.code) }
  { console.log(JSON.stringify(W_json[k])) }
  { const c = W_truthy[k]; if (c) console.log(c.code) }
  { console.log(Object.entries(W_whole).length) }
  { console.log(W_letSrc[k].code); T_letSrc = T_letSrc }
  { console.log(W_built[k].code) }
}
