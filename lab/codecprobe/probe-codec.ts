import { decodeSignalSessionRecord, encodeSignalSessionRecord } from '@signal/session/encoding'
import type { SignalSessionRecord } from '@signal/types'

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
console.log('decode', JSON.stringify(d))
console.log('same', Buffer.from(encodeSignalSessionRecord(d)).equals(Buffer.from(bytes)))
