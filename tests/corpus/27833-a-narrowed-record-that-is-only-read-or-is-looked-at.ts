// Wide carries bytes: such a record is copied field by field where it narrows, and only the grant judged here keeps the object.
// A view record narrowed into a type that drops members. A callee that only reads members cannot tell a copy from the object;
// one that enumerates, asks `in`, serialises, spreads, stores, returns or writes can, and must see the object.
type Wide = { id: string; name: string; a: number; b: number; c: number; d: number; e: number; f: number; g: number; extra: string; raw: Uint8Array }
type OnlyRead = Pick<Wide, 'id' | 'name'>
type Keys = Pick<Wide, 'id' | 'a'>
type Has = Pick<Wide, 'id' | 'b'>
type Json = Pick<Wide, 'id' | 'c'>
type Spread = Pick<Wide, 'id' | 'd'>
type Stored = Pick<Wide, 'id' | 'e'>
type Returned = Pick<Wide, 'id' | 'f'>
type Written = Pick<Wide, 'id' | 'g'>

const defaults: unknown = JSON.parse('{"g":7}')
function decode(): Wide {
  const source = Object.create(defaults as object) as Record<string, unknown>
  source.id = 'x'
  source.extra = 'kept'
  source.raw = new Uint8Array([1, 2])
  source.name = 'n'
  for (const k of ['a', 'b', 'c', 'd', 'e', 'f']) source[k] = k.length
  const made: unknown = source
  return made as Wide
}

function deeper(v: OnlyRead): string { return v.name }
function read(v: OnlyRead): string {
  const again = v
  return `${again.id}:${deeper(again)}`
}
function keys(v: Keys): string { return Object.keys(v).join() }
function has(v: Has): boolean { return 'extra' in v }
function json(v: Json): string { return JSON.stringify(v) }
function spread(v: Spread): string { return Object.keys({ ...v }).join() }
const kept: Stored[] = []
function store(v: Stored): void { kept.push(v) }
function give(v: Returned): Returned { return v }
function write(v: Written): void { v.id = 'written' }

const wide = decode()
console.log(read(wide))
console.log(keys(wide))
console.log(has(wide))
console.log(json(wide))
console.log(spread(wide))
store(wide)
console.log(Object.keys(kept[0]!).join())
console.log(Object.keys(give(wide)).join())
write(wide)
console.log(wide.id)
