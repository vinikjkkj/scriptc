// The same alias with no view at all: a literal, written through one name and deleted through the other.
type Wide = { id: string; name?: string }
const wide: Wide = { id: 'x' }
const other: Wide = wide
wide.name = 'a'
delete other.name
console.log(wide.name)
