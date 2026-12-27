// The value of an assignment has the right side's class for tsc and the target's class here: a field read straight off it.
class Op {
  len = 0
  next: Op | null = null
  tag(): string {
    return 'op' + this.len
  }
}

class VarintOp extends Op {
  extra = 7
  constructor(len: number) {
    super()
    this.len = len
  }
  tag(): string {
    return 'varint' + this.len
  }
}

let cursor: Op = new Op()
console.log((cursor = new VarintOp(3)).len, cursor.tag())
console.log((cursor = new VarintOp(4)).extra, cursor.len)

class Writer {
  head: Op = new Op()
  tail: Op
  total = 0
  constructor() {
    this.tail = this.head
  }
  push(len: number): Writer {
    this.total += (this.tail = this.tail.next = new VarintOp(len)).len
    return this
  }
  last(len: number): number {
    return (this.tail = new VarintOp(len)).extra + this.tail.len
  }
}

const writer = new Writer().push(5).push(2)
console.log(writer.total, writer.tail.tag(), writer.head.next?.tag(), writer.head.next?.next?.len)
console.log(writer.last(9), writer.tail.tag())
