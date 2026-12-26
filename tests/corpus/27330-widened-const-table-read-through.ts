// A constant table of records cast to a wider Record and only read by key or field is not converted into a second table: each read widens that one member.
type Entry = { readonly type: string; readonly defaultValue: boolean | number | string; readonly code: number }
type Name = 'alpha' | 'beta' | 'gamma'

const TABLE = {
  alpha: { type: 'bool', defaultValue: false, code: 1 },
  beta: { type: 'int', defaultValue: 7, code: 2 },
  gamma: { type: 'string', defaultValue: 'on', code: 3 },
}
const WIDE = TABLE as Readonly<Record<Name, Entry>>

function value(name: Name): string {
  return String(WIDE[name].defaultValue)
}
function both(name: Name): string {
  const config = WIDE[name]
  if (config.type === 'int') return `int ${String(config.defaultValue)} ${config.code}`
  return `${config.type} ${String(config.defaultValue)} ${config.code}`
}
// an inherited name is undefined to a `.defaultValue` read in Node; the declared member type cannot hold that, and the compiled read throws instead (an existing
// difference, with and without this rule): both are reported as absent
function inherited(name: string): string {
  try {
    const d = WIDE[name as Name].defaultValue
    return d === undefined ? 'absent' : 'present'
  } catch (e) {
    return e instanceof TypeError ? 'absent' : 'other'
  }
}

for (const name of ['alpha', 'beta', 'gamma'] as Name[]) console.log(value(name), both(name), WIDE[name].code)
console.log(WIDE.alpha.code, String(WIDE.gamma.defaultValue))
for (const name of ['nope', '']) {
  try {
    console.log(value(name as Name))
  } catch (e) {
    console.log(e instanceof TypeError, (e as Error).message)
  }
}
for (const name of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) console.log(name, inherited(name))
// a write to the source after the cast is the same object's member in Node
TABLE.beta.defaultValue = 70
TABLE.gamma.type = 'text'
console.log(value('beta'), both('beta'), both('gamma'))
