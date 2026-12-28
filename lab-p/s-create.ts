const proto: any = { tag: "proto", n: 0 }
function f(round: number): string {
  const o: any = Object.create(proto)
  return "ok " + round
}
console.log(f(0))
