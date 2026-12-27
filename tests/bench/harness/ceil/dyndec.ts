import { waproto } from './spec/proto'
import { PAYLOAD, N } from './common'
let sum = 0
for (let i = 0; i < N; i++) sum += waproto.RecordStructure.decode(PAYLOAD).currentSession === null ? 0 : 1
console.log('dec', sum)
