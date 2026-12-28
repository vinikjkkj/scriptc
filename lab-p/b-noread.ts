const proto: any = { tag: "proto", n: 0 }
function f(): string {
  const out: any[] = []
  for (let i = 0; i < 3; i++) {
    const o: any = Object.create(proto)
    o.n = i
    
    
    out.push(o)
  }
  let sum = 0
  for (const o of out) sum += 1
  return String(sum)
}
console.log(f())
