type Wide = { id: string; name?: string; extra?: string }
type Narrow = { id: string; name?: string }
function show(n: Narrow): void {
  console.log(Object.keys(n).join(), JSON.stringify(n), Object.keys({ ...n }).join())
}
const made: unknown = JSON.parse('{"id":"d"}')
show(made as Wide)
function build(): Wide {
  return { name: 'n', extra: 'e', id: 'x' }
}
function narrowed(w: Wide): void {
  show(w)
}
narrowed(build())
