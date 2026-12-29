// Rings that pass through module consts and are still standing when the program ends: the exit audit of the sanitized lane must find nothing.
interface Pair { other: Pair | null; name: string; fns: Array<() => string> }
const first: Pair = { other: null, name: "first", fns: [] }
const second: Pair = { other: first, name: "second", fns: [] }
first.other = second
first.fns.push(() => second.name + first.name)
const loose: any = { n: 1 }
loose.self = loose
const child: any = { parent: null, more: { up: null } }
child.parent = loose
child.more.up = loose
loose.child = child
const run = (): string => first.fns[0]!() + run.name
class Node3 {
  next: Node3 = this
  fn: () => string = () => run() + loose.n
}
const node = new Node3()
setTimeout(() => {
  console.log(run(), node.next.next.fn(), loose.child.more.up.self.n)
}, 1)
