// Only a binding that is never assigned keeps its value until exit: the value a module `let` drops is collected, ring and all. A const declared
// after a top-level await is assigned after the program's loop has started, and its dropped members are collected the same way.
interface Box { self: Box | null; buf: Buffer }
function box(i: number): Box {
  const b: Box = { self: null, buf: Buffer.alloc(512 * 1024, i & 255) }
  b.self = b
  return b
}
function loose(i: number): any {
  const b: any = { self: null, buf: Buffer.alloc(512 * 1024, i & 255) }
  b.self = b
  return b
}
let current: any = { held: null }
let typed: Box = box(0)
let sum = 0
const tick = () => new Promise<void>((done) => setTimeout(done, 0))
for (let i = 0; i < 3000; i++) {
  const next: any = { held: null, self: null }
  next.held = loose(i)
  next.self = next
  current = next
  typed = box(i)
  sum += current.held.buf[2] + typed.buf[2]!
  if (i % 200 === 0) await tick()
}
const late: any = { held: null }
for (let i = 0; i < 3000; i++) {
  late.held = loose(i)
  sum += late.held.buf[2]
  if (i % 200 === 0) await tick()
}
console.log(sum, typed.self === typed, current.self === current, late.held.buf.length, process.resourceUsage().maxRSS < 1.2e6)
export {}
