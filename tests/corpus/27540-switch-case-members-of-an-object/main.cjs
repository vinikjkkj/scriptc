'use strict'
// `switch (v) { case T.K: ... }` over members of a CommonJS export object: every case reads the member as it is at that moment.
const T = require('./types.cjs')

function name(v) {
  switch (v) {
    case T.TINY: return 'tiny'
    case T.SHORT: return 'short'
    case T.LONG: return 'long'
    case T.ALSO_LONG: return 'also long'
    case T.VARIABLE_LENGTH_BINARY_GEOMETRY: return 'geometry'
    case T.NOTHING: return 'nothing'
    case T.ZERO: return 'zero'
    case T.LATER: return 'later'
    default: return 'none'
  }
}
function all(tag) {
  const values = [1, 2, 3, 255, NaN, 0, -0, 40, 41, 7, '3', 'seven', true, null, undefined]
  const out = []
  for (const v of values) out.push(String(v) + '=' + name(v))
  console.log(tag, out.join(' '))
}

all('first')
all('again')
T.SHORT = 7
all('a member changed')
T.TINY = 7
all('two members equal, the first case wins')
T.TINY = 'seven'
all('a member became a string')
T.TINY = 1
delete T.LONG
all('a member deleted, the positions move')
T.LONG = 41
all('the member added back at the end')
let reads = 0
Object.defineProperty(T, 'ZERO', { get() { reads++; return 2 }, configurable: true, enumerable: true })
all('a member became a getter')
console.log('getter ran', reads)
