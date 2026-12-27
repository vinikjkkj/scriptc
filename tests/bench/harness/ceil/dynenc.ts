import { waproto } from './spec/proto'
import { PAYLOAD, N } from './common'
const one = waproto.RecordStructure.decode(PAYLOAD)
let sum = 0
let out: Uint8Array = PAYLOAD
for (let i = 0; i < N; i++) {
  out = waproto.RecordStructure.encode(one).finish()
  sum += out.length
}
console.log('enc', sum)
