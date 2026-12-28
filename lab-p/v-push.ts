function f(round: number): string {
  const out: any[] = []
  const o: any = {}
  out.push(o)
  for (const x of out) x.n
  return "ok " + round
}
console.log(f(0))
