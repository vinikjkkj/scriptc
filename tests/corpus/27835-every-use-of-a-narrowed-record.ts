// Wide carries bytes: such a record is copied field by field where it narrows, and only the grant judged here keeps the object.
// Every way a narrowed record can be used, one shape each: the ones that only read declared members, and the ones something could
// see the object through. The output is Node's whichever way a shape is decided; tests/harness/view-read-only.test.ts judges which.
type Wide = { id: string; extra: string; raw: Uint8Array; k01: number; k02: number; k03: number; k04: number; k05: number; k06: number; k07: number; k08: number; k09: number; k10: number; k11?: number; k12: number; k13: number; k14: number; k15: number; k16: number; k17: number; k18: number; k19: number; k20: number; k21: number; k22: number; k23: number; k24: number }
type T01 = Pick<Wide, 'id' | 'k01'>
type T02 = Pick<Wide, 'id' | 'k02'>
type T03 = Pick<Wide, 'id' | 'k03'>
type T04 = Pick<Wide, 'id' | 'k04'>
type T05 = Pick<Wide, 'id' | 'k05'>
type T06 = Pick<Wide, 'id' | 'k06'>
type T07 = Pick<Wide, 'id' | 'k07'>
type T08 = Pick<Wide, 'id' | 'k08'>
type T09 = Pick<Wide, 'id' | 'k09'>
type T10 = Pick<Wide, 'id' | 'k10'>
type T11 = Pick<Wide, 'id' | 'k11'>
type T12 = Pick<Wide, 'id' | 'k12'>
type T13 = Pick<Wide, 'id' | 'k13'>
type T14 = Pick<Wide, 'id' | 'k14'>
type T15 = Pick<Wide, 'id' | 'k15'>
type T16 = Pick<Wide, 'id' | 'k16'>
type T17 = Pick<Wide, 'id' | 'k17'>
type T18 = Pick<Wide, 'id' | 'k18'>
type T19 = Pick<Wide, 'id' | 'k19'>
type T20 = Pick<Wide, 'id' | 'k20'>
type T21 = Pick<Wide, 'id' | 'k21'>
type T22 = Pick<Wide, 'id' | 'k22'>
type T23 = Pick<Wide, 'id' | 'k23'>
type T24 = Pick<Wide, 'id' | 'k24'>

const defaults: unknown = JSON.parse('{"k09":7}')
function decode(): Wide {
  const source = Object.create(defaults as object) as Record<string, unknown>
  source.id = 'x'
  source.extra = 'kept'
  source.raw = new Uint8Array([1, 2])
  for (const k of ['k01', 'k02', 'k03', 'k04', 'k05', 'k06', 'k07', 'k08', 'k09', 'k10', 'k11', 'k12', 'k13', 'k14', 'k15', 'k16', 'k17', 'k18', 'k19', 'k20', 'k21', 'k22', 'k23', 'k24']) source[k] = k.length
  const made: unknown = source
  return made as Wide
}

function f01(v: T01): string { return `${v["id"]}${v["k01"]}` }
function f02(v: T02): string {
  const { id, k02 = 9 } = v
  return `${id}${k02}`
}
function f03({ id, k03 }: T03): string { return `${id}${k03}` }
function f04(v: T04): string { return `${typeof v.k04} ${v.k04 === 3} ${v.id}` }
const tail = (v: T05): string => v.id
function f05(v: T05): string {
  const again = v
  return tail(again) + again.k05
}
function down(v: T06, n: number): string { return n > 0 ? down(v, n - 1) : `${v.id}${v.k06}` }
function f06(v: T06): string { return down(v, 2) }
function f07(v: T07): string { return `${v!.id}${(v).k07}` }
async function f08(v: T08): Promise<string> {
  await null
  return `${v.id}${v.k08}`
}
function f09(v: T09): string {
  v.k09 = 90
  return v.id
}
function f10(v: T10): string {
  v.k10++
  return v.id
}
function f11(v: T11): string {
  delete v.k11
  return v.id
}
function f12(v: T12): string {
  const { id, ...rest } = v
  return id + rest.k12
}
function f13(v: T13): string { return Object.keys({ v }.v).join() }
const seen14: T14[] = []
function f14(v: T14): boolean { return seen14.includes(v) }
function f15(v: T15): string { return `${arguments.length}${v.id}` }
function f16(v: T16): string
function f16(v: T16): string { return v.id }
interface Reader { read(v: T17): string }
const reader: Reader = { read: (v) => v.id }
function f17(v: T17): string { return reader.read(v) }
let pick18 = (v: T18): string => v.id
function f18(v: T18): string { return pick18(v) }
const kept19: T19[] = []
function f19(v: T19, n = 1): string {
  if (n > 0) return f19(v, n - 1)
  kept19.push(v)
  return Object.keys(kept19[0]!).join()
}
function f20(v: T20): string {
  const later = (): string => v.id
  return later()
}
function f21(v: T21): string { return (v as T21).id }
function f22(v: T22): string { return (v satisfies T22).id }
function name<V extends { id: string }>(x: V): string { return x.id }
function f23(v: T23): string { return name(v) }
function f24(v: T24): string { return `${v}` }

const wide = decode()
async function main(): Promise<void> {
  console.log(f01(wide))
  console.log(f02(wide))
  console.log(f03(wide))
  console.log(f04(wide))
  console.log(f05(wide))
  console.log(f06(wide))
  console.log(f07(wide))
  console.log(await f08(wide))
  console.log(f09(wide))
  console.log(f10(wide))
  console.log(f11(wide))
  console.log(f12(wide))
  console.log(f13(wide))
  console.log(f14(wide))
  console.log(f15(wide))
  console.log(f16(wide))
  console.log(f17(wide))
  console.log(f18(wide))
  console.log(f19(wide))
  console.log(f20(wide))
  console.log(f21(wide))
  console.log(f22(wide))
  console.log(f23(wide))
  console.log(f24(wide))
  console.log(Object.keys(wide).join(), wide.k09, wide.k10, wide.k11)
}
main()
