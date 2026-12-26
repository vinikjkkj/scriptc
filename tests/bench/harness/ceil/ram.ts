import { waproto } from './spec/proto'
import { PAYLOAD } from './common'
const K = Number(process.env.K ?? 0)
const keep: object[] = []
for (let i = 0; i < K; i++) keep.push(waproto.RecordStructure.decode(PAYLOAD))
console.log('kept', keep.length)
