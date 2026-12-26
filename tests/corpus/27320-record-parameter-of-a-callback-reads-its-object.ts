// A callback that dynamic code calls with an object: the record parameter reads that object. Writes on either side are seen by the other, a
// stored or captured parameter keeps it alive, function members keep one identity, and a member of the wrong type that is never read is no error.
type Field = {
  type: 'BLOB' | 'TINY' | 'LONG'
  length: number
  table: string
  name: string
  alias?: string
  meta: unknown
  text: () => string
  bytes: () => string
}
type Cast = (field: Field, next: () => string) => string

function make(i: number, type: string): any {
  let used = 0
  return {
    type,
    length: 10 + i,
    table: 't',
    name: 'c' + i,
    meta: { id: i },
    text: () => 'S' + i + ':' + ++used,
    bytes: () => 'B' + i + ':' + ++used,
  }
}

const driver: any = (cb: any, types: string[]) => {
  const out: string[] = []
  for (let i = 0; i < types.length; i++) out.push(cb(make(i, types[i]!), () => 'next' + i))
  return out.join(' ')
}

const user: Cast = (field, next) => (field.name === 'c1' ? field.name + ':' + field.length : next())
const cast: Cast = (field, next) => {
  if (field.type === 'BLOB') return field.bytes() + field.bytes()
  if (field.type === 'TINY') return user(field, next)
  return next() + field.alias + String(field.meta === field.meta)
}
console.log(driver(cast, ['BLOB', 'TINY', 'LONG']))

// An instance of a class read through the same type: it is copied member by member, as before.
class Source {
  type = 'TINY'
  length = 5
  table = 'u'
  name = 'c1'
  meta = 0
  text = (): string => 'T'
  bytes = (): string => 'Y'
}
const instanceDriver: any = (cb: any, source: unknown) => cb(source, () => 'n')
console.log(instanceDriver(cast, new Source()), instanceDriver(cast, make(1, 'TINY')))

const held: Field[] = []
let later: () => string = () => ''
const source = make(7, 'BLOB')
const keep: any = (cb: any) => {
  cb(source, () => 'unused')
  source.length = 99
  source.name = 'changed'
}
const store: Cast = (field) => {
  held.push(field)
  later = () => field.name + field.length + field.bytes()
  console.log(field === field, field.bytes === field.bytes, field.name, field.length, field.alias)
  return ''
}
keep(store)
const first = held[0]!
console.log(first.name, first.length, later())
first.name = 'written'
console.log(source.name, first.name, later())

const bad: any = make(3, 'BLOB')
bad.length = 'oops'
const misuse: any = (cb: any) => cb(bad, () => '')
const named: Cast = (field) => field.name
console.log(misuse(named))
