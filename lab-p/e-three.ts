const o: any = { n: 1 }
const p: any = { b: 3, t: "ab" }
let sum = 0
sum += o.n + p.b + p.t.length
console.log(sum)
