type Wide = { id: string; name?: string; extra?: string }
type Narrow = { id: string; name?: string }
function say(v: unknown): void {
  console.log(Object.keys(v as object).join(), JSON.stringify(v), Object.keys({ ...(v as object) }).join())
}
const made: unknown = JSON.parse('{"extra":"e","id":"x"}')
const wide = made as Wide
wide.name = 'late'
const narrow: Narrow = wide
say(narrow)
const other = JSON.parse('{"name":"n","id":"y"}') as Wide
other.extra = 'z'
const second: Narrow = other
say(second)
