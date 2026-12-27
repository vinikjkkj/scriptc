// @ts-nocheck
// An untyped write to a declared field whose type converts but is not checked, on a class with a run-time property table.
class Box {
  constructor() {
    this.p = Promise.resolve(1)
    this.n = 1
  }
  put(k, v) {
    this[k] = v
  }
}
const b = new Box()
const mixed = [b, { other: true }, 'x']
const anyBox = mixed[Number('0')]
anyBox[['p', 'q'][Number('0')]] = Promise.resolve(2)
anyBox[['n', 'q'][Number('0')]] = 2
console.log('typed n', b.n)
console.log('untyped n', anyBox[['n'][Number('0')]])
b.p.then((v) => {
  console.log('typed p', v)
  anyBox[['p'][Number('0')]].then((w) => console.log('untyped p', w))
})
b.put(['p'][0], Promise.resolve(3))
b.p.then((v) => console.log('after put typed p', v))
