// An object born `{}` and filled later keeps its members through array literals, loops, patterns and literal members.
function fill(target, source) {
  for (const key in source) target[key] = source[key]
  return target
}

class Box {
  constructor() {
    this.o = {}
    fill(this.o, { a: 1, b: 'x' })
  }
}

function defaulted({ o = {} } = {}) {
  console.log('default', o.a, o.b)
}

function run(box) {
  const [first] = [box.o]
  console.log('array', first.a, first.b)
  for (const o of [box.o]) console.log('for-of', o.a, o.b)
  let assigned = {}
  ;[assigned] = [box.o]
  console.log('assign', assigned.a, assigned.b)
  const wrapper = { o: box.o }
  console.log('member', wrapper.o.a, wrapper.o.b)
  const list = []
  list.push(box.o)
  console.log('push', list[0].a, list[0].b)
  defaulted(box)
  box.o.a = 5
  console.log('alias', first.a, assigned.a, wrapper.o.a, list[0].a)
}

run(new Box())
