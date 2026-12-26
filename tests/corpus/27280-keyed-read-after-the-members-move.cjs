// A literal key read over objects whose member sits at different places, moves after a delete, or turns into an accessor; and writes
// by name into class fields through an untyped receiver.
function fill(target, source) {
  for (const key in source) target[key] = source[key]
  return target
}

const bags = [fill({}, { a: 1, b: 2, c: 3 }), fill({}, { c: 30, a: 10 }), fill({}, { z: 0 }), fill({}, { b: 200, c: 300, a: 100 })]
const read = (bag) => `${bag.a} ${bag.b} ${bag.c}`
for (let round = 0; round < 3; round++) for (const bag of bags) console.log(read(bag))

const moving = bags[0]
delete moving.a
console.log(read(moving))
moving.a = 'back'
console.log(read(moving))
Object.defineProperty(moving, 'b', { get: () => 'got', enumerable: true, configurable: true })
console.log(read(moving), Object.keys(moving).length)

class Packet {
  constructor() {
    this.start = 0
    this.offset = 0
  }
}
function place(target, n) {
  target.start = n
  target.offset = n + 4
}
const holder = fill({}, { packet: new Packet() })
for (let i = 0; i < 4; i++) {
  place(holder.packet, i * 1000)
  console.log(holder.packet.start, holder.packet.offset)
}
place(bags[2], 7)
console.log(Object.keys(bags[2]).join(), bags[2].start)
