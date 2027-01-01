import { proto } from './proto'
const T: any = proto.RecordStructure
const b: any = T.encode({ currentSession: { sessionVersion: 3, rootKey: Buffer.alloc(32, 1) }, previousSessions: [] }).finish()
console.log('p0', Buffer.from(b).toString('hex'), JSON.stringify(T.decode(b)).length)
