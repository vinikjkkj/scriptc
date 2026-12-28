const proto: any = { tag: "proto", n: 0 }
const out: any[] = []
for (let i = 0; i < 20; i++) {
  const o: any = Object.create(proto)
  o.n = i
  
  
  out.push(o)
}
let sum = 0
for (const o of out) sum += o.n + o.tag.length
console.log(sum)
