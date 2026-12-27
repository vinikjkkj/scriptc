import { waproto } from './spec/proto'
import { PAYLOAD, N } from './common'
const one = waproto.RecordStructure.decode(PAYLOAD)
let sum = 0
for (let i = 0; i < N; i++) sum += waproto.RecordStructure.encode(one).finish().length
console.log('enc', sum)
