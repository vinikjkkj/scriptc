// Wide carries bytes: such a record is copied field by field where it narrows, and only the grant judged here keeps the object.
// The outer narrowed record is only read, but what it holds is narrowed too: the nested record and the elements of the array must
// still be the objects they were, with every member.
type Wide = { id: string; inner: { p: number; q: number }; list: { r: number; s: number }[]; extra: string; raw: Uint8Array }
type Narrow = { id: string; inner: { p: number }; list: { r: number }[] }

function decode(): Wide {
  const source = JSON.parse('{"id":"x","inner":{"p":1,"q":2},"list":[{"r":3,"s":4}],"extra":"e"}') as Record<string, unknown>
  source.raw = new Uint8Array([1, 2])
  const made: unknown = source
  return made as Wide
}

function look(v: Narrow): void {
  console.log(v.id, v.inner.p, v.list[0]!.r)
  console.log(Object.keys(v.inner).join(), JSON.stringify(v.list[0]))
  const stored: { p: number }[] = []
  stored.push(v.inner)
  console.log(JSON.stringify(stored), v.list.length)
}

look(decode())
