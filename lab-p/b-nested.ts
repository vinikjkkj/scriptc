const o: any = {}
o.nested = JSON.parse('{"b":[1,2,3]}')
let sum = 0
sum += o.nested.b[2]
console.log(sum)
