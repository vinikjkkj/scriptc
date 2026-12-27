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

function bad(): void {
  eval(process.argv[2]!)
  const w = new WeakRef({})
  with (w) {}
}
