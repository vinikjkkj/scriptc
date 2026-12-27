import { decode, encode } from './es/es6a'
import { PAYLOAD, N } from './common'
const one = decode(PAYLOAD)
let sum = 0
let out: Uint8Array = PAYLOAD
for (let i = 0; i < N; i++) {
  out = encode(one)
  sum += out.length
}
console.log('enc', sum)
