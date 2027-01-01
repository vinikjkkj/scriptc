import { decodeSignalSessionRecord, encodeSignalSessionRecord } from 'zapo-js/signal'
import type { SignalSessionRecord } from 'zapo-js/signal'

const k = (n: number, v: number): Uint8Array => new Uint8Array(Buffer.alloc(n, v))
const rec: SignalSessionRecord = {
    local: { regId: 5, pubKey: k(33, 1) },
    remote: { regId: 700000, pubKey: k(33, 2) },
    rootKey: k(32, 3),
    sendChain: { ratchetKey: { pubKey: k(33, 4), privKey: k(32, 5) }, nextMsgIndex: 9, chainKey: k(32, 6) },
    recvChains: [],
    initialExchangeInfo: { remoteOneTimeId: 1, remoteSignedId: 2, localOneTimePubKey: k(33, 12) },
    prevSendChainHighestIndex: 4,
    aliceBaseKey: k(33, 13),
    prevSessions: []
}
const bytes = encodeSignalSessionRecord(rec)
console.log('encode', Buffer.from(bytes).toString('hex'))
const d = decodeSignalSessionRecord(bytes)
const h = (x: Uint8Array | null | undefined): string => (x === null || x === undefined ? '-' : Buffer.from(x).toString('hex'))
console.log('decode', d.local.regId, h(d.local.pubKey), d.remote.regId, h(d.remote.pubKey), h(d.rootKey))
console.log('chain', h(d.sendChain.ratchetKey.pubKey), h(d.sendChain.ratchetKey.privKey), d.sendChain.nextMsgIndex, h(d.sendChain.chainKey))
const i = d.initialExchangeInfo
if (i !== null) console.log('initial', i.remoteOneTimeId, i.remoteSignedId, h(i.localOneTimePubKey))
console.log('rest', d.recvChains.length, d.prevSendChainHighestIndex, h(d.aliceBaseKey), d.prevSessions.length)
console.log('same', Buffer.from(encodeSignalSessionRecord(d)).equals(Buffer.from(bytes)))
