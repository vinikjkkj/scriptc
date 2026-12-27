type O = { n?: number; s?: string }
function twice(x: number): number {
  return x * 2
}
function run(opts: O): void {
  const m = { ...{ n: 1, s: 'd' }, ...opts }
  console.log(m.n + 1, m.n ?? 9, m.s ?? 'fallback', 'n' in m, 's' in m)
  console.log(JSON.stringify(m), Object.keys(m).join())
  console.log(twice(m.n), m.n === undefined, typeof m.s, m)
}
run({ n: undefined, s: undefined })
run({})
run({ n: 5, s: 'x' })

type A = { kind: "a"; n?: number }
type B = { kind: "b"; n?: number }
function bad(src: A | B): void {
  const m = { ...{ n: 1 }, ...src }
  console.log(m.kind)
}
bad({ kind: "a" })

const o: ({ id: string } | undefined)[] = [undefined]
console.log(JSON.stringify(o))
