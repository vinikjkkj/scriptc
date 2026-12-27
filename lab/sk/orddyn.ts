type Wide = { id: string; name?: string; extra?: string }
type Narrow = { id: string; name?: string }
function show(n: Narrow): void {
  console.log(Object.keys(n).join(), JSON.stringify(n), Object.keys({ ...n }).join())
}
const made: unknown = JSON.parse('{"name":"n","extra":"e","id":"x"}')
const wide = made as Wide
const narrow: Narrow = wide
show(narrow)
show(wide)
