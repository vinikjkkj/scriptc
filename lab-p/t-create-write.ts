const proto: any = { tag: "proto", n: 0 }
function f(round: number): string {
  const o: any = Object.create(proto)
  o.n = 1
  return "ok " + round
}
console.log(f(0))
