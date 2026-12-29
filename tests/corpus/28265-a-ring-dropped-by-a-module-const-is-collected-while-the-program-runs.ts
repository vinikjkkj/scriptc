// What a module-level const holds lives until exit, what it has held does not: a ring hung under a const object, map, array, class instance or
// function and dropped from it again is collected while the program runs. Each ring holds half a megabyte, so peak resident memory says whether
// the drops were reclaimed.
class Ring {
  payload: Buffer
  peer: Ring | null = null
  constructor(n: number) {
    this.payload = Buffer.alloc(512 * 1024, n & 255)
  }
}
class Shelf {
  held: Ring | null = null
}
function ring(n: number): Ring {
  const a = new Ring(n)
  const b = new Ring(n + 1)
  a.peer = b
  b.peer = a
  return a
}
const table: any = { held: null }
const byName = new Map<string, Ring>()
const list: Ring[] = []
const shelf = new Shelf()
const tag: any = () => "tag"
let sum = 0
function step(i: number): void {
  const at = i % 5
  if (at === 0) {
    table.held = ring(i)
    sum += table.held.peer.payload[3]
    table.held = null
  } else if (at === 1) {
    byName.set("k", ring(i))
    sum += byName.get("k")!.peer!.payload[3]
    byName.delete("k")
  } else if (at === 2) {
    list.push(ring(i))
    sum += list[0]!.peer!.payload[3]
    list.pop()
  } else if (at === 3) {
    shelf.held = ring(i)
    sum += shelf.held.peer!.payload[3]
    shelf.held = null
  } else {
    tag.held = ring(i)
    sum += tag.held.peer.payload[3]
    delete tag.held
  }
}
let i = 0
function batch(): void {
  for (let k = 0; k < 250; k++) step(i++)
  if (i < 5000) setTimeout(batch, 0)
  else console.log(sum, byName.size, list.length, table.held, shelf.held === null, tag(), process.resourceUsage().maxRSS < 1.2e6)
}
setTimeout(batch, 0)
