import { decode, encode } from './es/es6'
import { PAYLOAD, N } from './common'
const one = decode(PAYLOAD)
let sum = 0
for (let i = 0; i < N; i++) sum += encode(one).length
console.log('enc', sum)
