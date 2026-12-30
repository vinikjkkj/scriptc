// plant.ts (LAB, agentreq): the shape itself, 1,000 times each: a field of an untyped object read, converted and released, its owner alive
const o: any = JSON.parse('{"s":"abc","n":7,"r":{"b":1}}')
let k = 0
for (let i = 0; i < 1000; i++) {
  const s: string = o.s
  const n: number = o.n
  const r: { b: number } = o.r
  k += s.length + n + r.b
}
console.log(k)
