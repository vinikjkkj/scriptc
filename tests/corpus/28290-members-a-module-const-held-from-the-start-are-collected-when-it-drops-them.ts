// Members a module const holds before the program's loop starts are not permanent: dropped later, their rings are collected. 600 rings of a
// megabyte are held at the start and dropped, then 600 more are built and kept: peak resident memory says whether the first ones were freed.
class Ring {
  peer: Ring | null = null
  buf: Buffer
  constructor(n: number) {
    this.buf = Buffer.alloc(512 * 1024, n & 255)
  }
}
function ring(n: number): Ring {
  const a = new Ring(n)
  const b = new Ring(n + 1)
  a.peer = b
  b.peer = a
  return a
}
const list: Ring[] = []
const table: any = {}
const holder: { inner: { items: Ring[] } } = { inner: { items: [] } }
for (let i = 0; i < 200; i++) {
  list.push(ring(i))
  table["k" + i] = ring(i)
  holder.inner.items.push(ring(i))
}
const kept: Ring[] = []
let sum = 0
function drop(): void {
  while (list.length > 0) sum += list.pop()!.peer!.buf[3]!
  for (let i = 0; i < 200; i++) delete table["k" + i]
  while (holder.inner.items.length > 0) sum += holder.inner.items.pop()!.peer!.buf[3]!
  for (let i = 0; i < 100000; i++) {
    const o: any = { n: i }
    o.self = o
    sum += o.self.n & 1
  }
  setTimeout(fill, 0)
}
function fill(): void {
  for (let i = 0; i < 600; i++) kept.push(ring(i))
  console.log(sum, kept.length, list.length, holder.inner.items.length, Object.keys(table).length, process.resourceUsage().maxRSS < 1.0e6)
}
setTimeout(drop, 0)
