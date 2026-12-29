// proto-probe.cjs <zapo tree> (LAB, ram10): the prototype of a decoded Message in this tree and what it answers
const path = require('path'), fs = require('fs')
const tree = process.argv[2]
const file = ['spec/proto/index.js', 'packages/core/spec/proto/index.js'].map(p => path.join(tree, p)).find(fs.existsSync)
if (!file) throw new Error('no spec/proto under ' + tree + ': ' + fs.readdirSync(tree))
const m = require(file)
const proto = m.proto || m.waproto || m.default || m
const M = proto.Message
const d = M.decode(M.encode({ conversation: 'x' }).finish())
console.log('file', file, 'own', JSON.stringify(Object.getOwnPropertyNames(d)))
let p = Object.getPrototypeOf(d), depth = 0
while (p && p !== Object.prototype) {
  const kinds = {}
  for (const n of Object.getOwnPropertyNames(p)) {
    const q = Object.getOwnPropertyDescriptor(p, n)
    const k = q.get || q.set ? 'accessor' : q.value === null ? 'null' : Array.isArray(q.value) ? 'array' : typeof q.value
    ;(kinds[(q.enumerable ? '' : 'hidden ') + k] ||= []).push(n)
  }
  console.log('chain', depth++, p.constructor && p.constructor.name, Object.entries(kinds).map(([k, v]) => `${k}=${v.length}`).join(' '))
  for (const [k, v] of Object.entries(kinds)) if (k !== 'null') console.log('   ', k, v.join(','))
  console.log('   nullnames', (kinds.null || []).join(','))
  p = Object.getPrototypeOf(p)
}
