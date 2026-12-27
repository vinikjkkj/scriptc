type O = { n?: number; t?: string }
function run(a: O, b: O): void {
  const inner = { ...{ n: 1, t: 'base' }, ...a }
  const m = { ...inner, ...b }
  console.log(m.n, m.t, m.n + 1, JSON.stringify(m), Object.keys(m).join())
  const three = { ...{ n: 2, t: 'z' }, ...a, ...b }
  console.log(three.n, three.t, three.n ?? 7, 't' in three, JSON.stringify(three))
}
run({ n: undefined }, {})
run({}, { t: undefined })
run({ n: 3 }, { n: undefined, t: 'q' })
run({ n: undefined }, { n: 4 })
