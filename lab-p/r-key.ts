function f(round: number): string {
  const o: any = {}
  o["key" + ((1 + round) % 50)] = [1, String(1)]
  return "ok " + round
}
console.log(f(0))
