const proto: any = { tag: "proto", n: 0 }
const o: any = Object.create(proto)
let sum = 0
sum += o.tag.length
console.log(sum)
