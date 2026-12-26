// A JSDoc parameter type that names fewer members than the object has does not hide the others.
function fill(target, source) {
  for (const key in source) target[key] = source[key]
  return target
}

/** @param {{ a: number }} x */
function narrow(x) {
  console.log(x.a, x.b, x.missing, Object.keys(x).join())
  x.a = 8
}

const o = {}
fill(o, { a: 1, b: 'x' })
narrow(o)
console.log('alias', o.a)
