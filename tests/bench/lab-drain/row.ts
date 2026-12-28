// build many dynamic objects, drop them, stay quiet past the idle trim, build again: what comes off the free lists after a drain must be whole
const proto: any = { tag: "proto", n: 0 }
function build(round: number): string {
  const out: any[] = []
  for (let i = 0; i < 20000; i++) {
    const o: any = Object.create(proto)
    o.n = i
    o["key" + ((i + round) % 50)] = [i, String(i)]
    o.nested = JSON.parse('{"a":1,"b":[1,2,3],"c":"x"}')
    out.push(o)
  }
  let sum = 0
  for (const o of out) sum += o.n + o.nested.b[2] + o.tag.length
  return String(sum) + " " + JSON.stringify(out[7]) + " " + JSON.stringify(out[out.length - 1])
}
async function main(): Promise<void> {
  for (let round = 0; round < 3; round++) {
    console.log(round, build(round))
    await new Promise<void>((r) => setTimeout(r, 2500))
  }
}
void main()
