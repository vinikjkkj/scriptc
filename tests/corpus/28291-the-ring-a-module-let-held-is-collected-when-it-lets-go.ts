// A module `let` keeps nothing for ever: the value it held when the program's loop started is collected once it is assigned again. That value
// is a ring of 600 megabytes; 600 more are built afterwards, and peak resident memory says whether the first were freed.
function big(n: number): any {
  const o: any = { bufs: [] }
  for (let i = 0; i < 600; i++) o.bufs.push(Buffer.alloc(1024 * 1024, (n + i) & 255))
  o.self = o
  return o
}
let current: any = big(1)
let sum = 0
function drop(): void {
  sum += current.self.bufs[7][3]
  current = null
  for (let i = 0; i < 100000; i++) {
    const o: any = { n: i }
    o.self = o
    sum += o.self.n & 1
  }
  setTimeout(fill, 0)
}
function fill(): void {
  current = big(2)
  console.log(sum, current.self.bufs.length, process.resourceUsage().maxRSS < 1.0e6)
}
setTimeout(drop, 0)
