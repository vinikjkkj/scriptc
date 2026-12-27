class Packet {
  writeDouble(n) {
    return n + 1
  }
  static make() {
    return 2
  }
}
const box = { p: new Packet() }
function read(o) {
  return o.writeDouble
}
const a = Packet.prototype.writeDouble
const b = Packet.prototype.writeDouble
console.log(a === b, Packet.prototype.writeDouble === Packet.prototype.writeDouble)
console.log(read(box.p) === read(new Packet()), box.p.writeDouble === a)
console.log(Packet.make === Packet.make, a.call(box.p, 1))
const set = new Set([a, b, read(box.p)])
console.log(set.size)
