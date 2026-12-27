import { decode, encode } from './es/es5n'
import { PAYLOAD, N, report } from './common'
let sum = 0
let last: Uint8Array = PAYLOAD
let t0 = performance.now()
for (let i = 0; i < N; i++) {
  last = encode(decode(PAYLOAD))
  sum += last.length
}
report('es5n-both', t0, sum, last)
let keep: object = last
t0 = performance.now()
for (let i = 0; i < N; i++) keep = decode(PAYLOAD)
report('es5n-decode', t0, sum, last)
