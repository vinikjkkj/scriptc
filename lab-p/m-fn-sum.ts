const proto: any = { tag: "proto", n: 0 }
function build(round: number): string {
  const out: any[] = []
  for (let i = 0; i < 20; i++) {
    const o: any = Object.create(proto)
    o.n = i
    o["key" + ((i + round) % 50)] = [i, String(i)]
    o.nested = JSON.parse('{"a":1,"b":[1,2,3],"c":"x"}')
    out.push(o)
  }
  let sum = 0
  for (const o of out) sum += o.n + o.nested.b[2] + o.tag.length
  return String(sum)
}
console.log(build(0))
