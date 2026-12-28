const proto: any = { tag: "proto", n: 0 }
const o: any = Object.create(proto)
o.n = 5
let sum = 0
sum += o.n
console.log(sum)
