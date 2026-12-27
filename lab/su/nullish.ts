type O = { n?: number | null }
function run(opts: O): void {
  const m = { ...{ n: 1 }, ...opts }
  console.log(m.n, m.n ?? 9, 'n' in m, JSON.stringify(m))
}
run({ n: null })
run({ n: undefined })
run({})
