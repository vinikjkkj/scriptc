import { waproto } from './spec/proto'
import { PAYLOAD, N, report } from './common'
let sum = 0
let last: Uint8Array = PAYLOAD
let t0 = performance.now()
for (let i = 0; i < N; i++) {
  const r = waproto.RecordStructure.decode(PAYLOAD)
  last = waproto.RecordStructure.encode(r).finish()
  sum += last.length
}
report('dyn-both', t0, sum, last)

sum = 0
t0 = performance.now()
for (let i = 0; i < N; i++) sum += waproto.RecordStructure.decode(PAYLOAD).currentSession === null ? 0 : 1
report('dyn-decode', t0, sum, last)
