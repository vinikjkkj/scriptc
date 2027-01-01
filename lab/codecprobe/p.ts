import { waproto as proto } from './spec/proto'
import { labInstall } from './lab-codec'
const R: any = proto.RecordStructure
const key = (n: number, v: number): Uint8Array => Buffer.alloc(n, v)
const rec = {
  currentSession: {
    sessionVersion: 3, localRegistrationId: 5, remoteRegistrationId: 700000, localIdentityPublic: key(33, 1), remoteIdentityPublic: key(33, 2), rootKey: key(32, 3),
    senderChain: { senderRatchetKey: key(33, 4), senderRatchetKeyPrivate: key(32, 5), chainKey: { index: 9, key: key(32, 6) }, messageKeys: [] },
    receiverChains: [{ senderRatchetKey: key(33, 7), chainKey: { index: 1, key: key(32, 8) }, messageKeys: [{ index: 2, cipherKey: key(32, 9), macKey: key(32, 10), iv: key(16, 11) }] }],
    pendingPreKey: { preKeyId: 1, signedPreKeyId: 2, baseKey: key(33, 12) },
    aliceBaseKey: key(33, 13)
  },
  previousSessions: []
}
const before: Uint8Array = R.encode(rec).finish()
const ref = JSON.stringify(R.decode(before))
labInstall()
console.log('encode', Buffer.from(R.encode(rec).finish()).toString('hex'))
const d = R.decode(before)
console.log('decode', JSON.stringify(d))
console.log('same', JSON.stringify(d) === ref, Buffer.from(R.encode(d).finish()).equals(Buffer.from(before)))
const bad = Buffer.concat([Buffer.from(before), Buffer.from([0x78, 0x01])])
console.log('left on unknown', JSON.stringify(R.decode(bad)) === ref)
