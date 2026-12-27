type A = { kind: 'a'; n?: number; t?: string }
type B = { kind: 'b'; n?: number }
function run(src: A | B): void {
  const d: { kind: string; n: number; t: string } = { kind: 'z', n: 1, t: 'd' }
  const m = { ...d, ...src }
  console.log(m.kind, m.n, m.t, m.n ?? 9, 'n' in m, JSON.stringify(m), Object.keys(m).join())
}
run({ kind: 'a', n: undefined, t: undefined })
run({ kind: 'b', n: undefined })
run({ kind: 'b' })
run({ kind: 'a', n: 2, t: 'u' })

const o: ({ id: string } | undefined)[] = [undefined]
console.log(JSON.stringify(o))
