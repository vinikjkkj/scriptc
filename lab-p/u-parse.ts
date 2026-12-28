function f(round: number): string {
  const o: any = {}
  o.nested = JSON.parse('{"a":1}')
  return "ok " + round
}
console.log(f(0))
