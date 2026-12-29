// A ring that holds what a module const holds is still garbage once nothing else holds it, and so is what only the ring holds; the const and
// its members are untouched. The second object carries the weight: peak resident memory says whether it was freed with its ring.
interface Node2 { peer: Node2 | null; keep: { n: number; name: string }; other: { buf: Buffer } | null }
const keep = { n: 7, name: "kept" }
const keepDyn: any = JSON.parse(`{"n":9,"list":[1,2,3]}`)
let sum = 0
function once(i: number): void {
  const a: Node2 = { peer: null, keep, other: { buf: Buffer.alloc(512 * 1024, i & 255) } }
  const b: Node2 = { peer: a, keep, other: null }
  a.peer = b
  sum += a.other!.buf[5]! + b.peer!.keep.n
  const d: any = { shared: null, self: null, own: { buf: Buffer.alloc(512 * 1024, i & 255) } }
  d.shared = keepDyn
  d.self = d
  sum += d.own.buf[9] + d.shared.n
}
let i = 0
async function main(): Promise<void> {
  while (i < 3000) {
    for (let k = 0; k < 200; k++) once(i++)
    await new Promise<void>((done) => setTimeout(done, 0))
  }
  console.log(sum, keep.n, keep.name, JSON.stringify(keepDyn), process.resourceUsage().maxRSS < 1.2e6)
}
main()
