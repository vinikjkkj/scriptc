// lab arm H (never lands): the session record codec hand-written with declared types
import { proto, type Proto } from '@proto'
const ARM = 'h'
type IRec = Proto.IRecordStructure
type ISession = Proto.ISessionStructure
type IChain = Proto.SessionStructure.IChain
type IChainKey = Proto.SessionStructure.Chain.IChainKey
type IMsgKey = Proto.SessionStructure.Chain.IMessageKey
type IPre = Proto.SessionStructure.IPendingPreKey
type IKex = Proto.SessionStructure.IPendingKeyExchange
const CHECK = process.env.LABCODEC_CHECK === '1'
const PLANT = process.env.LABCODEC_PLANT === '1'
let nEnc = 0
let nDec = 0
let nChk = 0
let nBad = 0
function note(): void {
    if (CHECK || ((nEnc + nDec) & 15) === 1) console.error(`LABCODEC ${ARM} enc=${nEnc} dec=${nDec} chk=${nChk} bad=${nBad}`)
}
function refEncode(m: any): Uint8Array {
    return (proto.RecordStructure as any).encode(m).finish()
}
function plant(bytes: Uint8Array): any {
    const p: any = (proto.RecordStructure as any).decode(bytes)
    if (p.currentSession) p.currentSession.previousCounter = ((p.currentSession.previousCounter as number) | 0) + 1
    return p
}
function same(a: Uint8Array, b: Uint8Array, what: string): void {
    nChk += 1
    if (!Buffer.from(a).equals(Buffer.from(b))) {
        nBad += 1
        if (nBad < 4) console.error(`LABCODEC MISMATCH ${ARM} ${what} ${a.length} ${b.length}`)
    }
}
class W {
    buf: Uint8Array = new Uint8Array(4096)
    len = 0
    need(n: number): void {
        if (this.len + n <= this.buf.length) return
        let cap = this.buf.length * 2
        while (cap < this.len + n) cap *= 2
        const next = new Uint8Array(cap)
        next.set(this.buf.subarray(0, this.len), 0)
        this.buf = next
    }
    u32(value: number): void {
        let v = value >>> 0
        this.need(5)
        while (v > 127) {
            this.buf[this.len++] = (v & 127) | 128
            v >>>= 7
        }
        this.buf[this.len++] = v
    }
    num(tag: number, v: number): void {
        this.u32(tag)
        this.u32(v)
    }
    bytes(tag: number, b: Uint8Array): void {
        this.u32(tag)
        this.u32(b.length)
        this.need(b.length)
        this.buf.set(b, this.len)
        this.len += b.length
    }
    begin(tag: number): number {
        this.u32(tag)
        this.need(1)
        this.len += 1
        return this.len
    }
    end(start: number): void {
        const n = this.len - start
        if (n < 128) {
            this.buf[start - 1] = n
            return
        }
        let extra = 0
        for (let v = n >>> 7; v > 0; v >>>= 7) extra++
        this.need(extra)
        this.buf.copyWithin(start + extra, start, this.len)
        this.len += extra
        let p = start - 1
        let v = n
        while (v > 127) {
            this.buf[p++] = (v & 127) | 128
            v >>>= 7
        }
        this.buf[p] = v
    }
    finish(): Uint8Array {
        const out = Buffer.allocUnsafe(this.len)
        out.set(this.buf.subarray(0, this.len), 0)
        return out
    }
}
const shared = new W()
function wChainKey(w: W, m: IChainKey): void {
    if (m.index != null) w.num(8, m.index)
    if (m.key != null) w.bytes(18, m.key)
}
function wMsgKey(w: W, m: IMsgKey): void {
    if (m.index != null) w.num(8, m.index)
    if (m.cipherKey != null) w.bytes(18, m.cipherKey)
    if (m.macKey != null) w.bytes(26, m.macKey)
    if (m.iv != null) w.bytes(34, m.iv)
}
function wChain(w: W, m: IChain): void {
    if (m.senderRatchetKey != null) w.bytes(10, m.senderRatchetKey)
    if (m.senderRatchetKeyPrivate != null) w.bytes(18, m.senderRatchetKeyPrivate)
    const ck = m.chainKey
    if (ck != null) {
        const s = w.begin(26)
        wChainKey(w, ck)
        w.end(s)
    }
    const mks = m.messageKeys
    if (mks != null) {
        for (let i = 0; i < mks.length; ++i) {
            const s = w.begin(34)
            wMsgKey(w, mks[i])
            w.end(s)
        }
    }
}
function wPre(w: W, m: IPre): void {
    if (m.preKeyId != null) w.num(8, m.preKeyId)
    if (m.baseKey != null) w.bytes(18, m.baseKey)
    const signed = m.signedPreKeyId
    if (signed != null) {
        if (signed < 0) throw new Error('lab: negative signedPreKeyId')
        w.num(24, signed)
    }
    if (m.kyberPreKeyId != null) w.num(32, m.kyberPreKeyId)
    if (m.kyberCiphertext != null) w.bytes(42, m.kyberCiphertext)
}
function wKex(w: W, m: IKex): void {
    if (m.sequence != null) w.num(8, m.sequence)
    if (m.localBaseKey != null) w.bytes(18, m.localBaseKey)
    if (m.localBaseKeyPrivate != null) w.bytes(26, m.localBaseKeyPrivate)
    if (m.localRatchetKey != null) w.bytes(34, m.localRatchetKey)
    if (m.localRatchetKeyPrivate != null) w.bytes(42, m.localRatchetKeyPrivate)
    if (m.localIdentityKey != null) w.bytes(58, m.localIdentityKey)
    if (m.localIdentityKeyPrivate != null) w.bytes(66, m.localIdentityKeyPrivate)
}
function wSession(w: W, m: ISession): void {
    if (m.sessionVersion != null) w.num(8, m.sessionVersion)
    if (m.localIdentityPublic != null) w.bytes(18, m.localIdentityPublic)
    if (m.remoteIdentityPublic != null) w.bytes(26, m.remoteIdentityPublic)
    if (m.rootKey != null) w.bytes(34, m.rootKey)
    if (m.previousCounter != null) w.num(40, m.previousCounter)
    const sc = m.senderChain
    if (sc != null) {
        const s = w.begin(50)
        wChain(w, sc)
        w.end(s)
    }
    const rcs = m.receiverChains
    if (rcs != null) {
        for (let i = 0; i < rcs.length; ++i) {
            const s = w.begin(58)
            wChain(w, rcs[i])
            w.end(s)
        }
    }
    const kex = m.pendingKeyExchange
    if (kex != null) {
        const s = w.begin(66)
        wKex(w, kex)
        w.end(s)
    }
    const pre = m.pendingPreKey
    if (pre != null) {
        const s = w.begin(74)
        wPre(w, pre)
        w.end(s)
    }
    if (m.remoteRegistrationId != null) w.num(80, m.remoteRegistrationId)
    if (m.localRegistrationId != null) w.num(88, m.localRegistrationId)
    const refresh = m.needsRefresh
    if (refresh != null) w.num(96, refresh ? 1 : 0)
    if (m.aliceBaseKey != null) w.bytes(106, m.aliceBaseKey)
}
function write(m: IRec): Uint8Array {
    const w = shared
    w.len = 0
    const cur = m.currentSession
    if (cur != null) {
        const s = w.begin(10)
        wSession(w, cur)
        w.end(s)
    }
    const prev = m.previousSessions
    if (prev != null) {
        for (let i = 0; i < prev.length; ++i) {
            const s = w.begin(18)
            wSession(w, prev[i])
            w.end(s)
        }
    }
    return w.finish()
}
class R {
    buf: Uint8Array
    pos = 0
    constructor(buf: Uint8Array) {
        this.buf = buf
    }
    u32(): number {
        let v = 0
        let shift = 0
        for (;;) {
            const b = this.buf[this.pos++]
            v |= (b & 127) << shift
            if (b < 128) return v >>> 0
            shift += 7
        }
    }
    bytes(): Uint8Array {
        const n = this.u32()
        const out = this.buf.subarray(this.pos, this.pos + n)
        this.pos += n
        return out
    }
    sub(): number {
        const n = this.u32()
        return this.pos + n
    }
}
function bad(t: number): Error {
    return new Error(`lab: tag ${t}`)
}
function rChainKey(r: R, end: number): IChainKey {
    let index: number | null = null
    let key: Uint8Array | null = null
    while (r.pos < end) {
        const t = r.u32()
        if (t === 8) index = r.u32()
        else if (t === 18) key = r.bytes()
        else throw bad(t)
    }
    return { index, key }
}
function rMsgKey(r: R, end: number): IMsgKey {
    let index: number | null = null
    let cipherKey: Uint8Array | null = null
    let macKey: Uint8Array | null = null
    let iv: Uint8Array | null = null
    while (r.pos < end) {
        const t = r.u32()
        if (t === 8) index = r.u32()
        else if (t === 18) cipherKey = r.bytes()
        else if (t === 26) macKey = r.bytes()
        else if (t === 34) iv = r.bytes()
        else throw bad(t)
    }
    return { index, cipherKey, macKey, iv }
}
function rChain(r: R, end: number): IChain {
    let senderRatchetKey: Uint8Array | null = null
    let senderRatchetKeyPrivate: Uint8Array | null = null
    let chainKey: IChainKey | null = null
    const messageKeys: IMsgKey[] = []
    while (r.pos < end) {
        const t = r.u32()
        if (t === 10) senderRatchetKey = r.bytes()
        else if (t === 18) senderRatchetKeyPrivate = r.bytes()
        else if (t === 26) chainKey = rChainKey(r, r.sub())
        else if (t === 34) messageKeys.push(rMsgKey(r, r.sub()))
        else throw bad(t)
    }
    return { senderRatchetKey, senderRatchetKeyPrivate, chainKey, messageKeys }
}
function rPre(r: R, end: number): IPre {
    let preKeyId: number | null = null
    let baseKey: Uint8Array | null = null
    let signedPreKeyId: number | null = null
    let kyberPreKeyId: number | null = null
    let kyberCiphertext: Uint8Array | null = null
    while (r.pos < end) {
        const t = r.u32()
        if (t === 8) preKeyId = r.u32()
        else if (t === 18) baseKey = r.bytes()
        else if (t === 24) signedPreKeyId = r.u32() | 0
        else if (t === 32) kyberPreKeyId = r.u32()
        else if (t === 42) kyberCiphertext = r.bytes()
        else throw bad(t)
    }
    return { preKeyId, baseKey, signedPreKeyId, kyberPreKeyId, kyberCiphertext }
}
function rKex(r: R, end: number): IKex {
    let sequence: number | null = null
    let localBaseKey: Uint8Array | null = null
    let localBaseKeyPrivate: Uint8Array | null = null
    let localRatchetKey: Uint8Array | null = null
    let localRatchetKeyPrivate: Uint8Array | null = null
    let localIdentityKey: Uint8Array | null = null
    let localIdentityKeyPrivate: Uint8Array | null = null
    while (r.pos < end) {
        const t = r.u32()
        if (t === 8) sequence = r.u32()
        else if (t === 18) localBaseKey = r.bytes()
        else if (t === 26) localBaseKeyPrivate = r.bytes()
        else if (t === 34) localRatchetKey = r.bytes()
        else if (t === 42) localRatchetKeyPrivate = r.bytes()
        else if (t === 58) localIdentityKey = r.bytes()
        else if (t === 66) localIdentityKeyPrivate = r.bytes()
        else throw bad(t)
    }
    return { sequence, localBaseKey, localBaseKeyPrivate, localRatchetKey, localRatchetKeyPrivate, localIdentityKey, localIdentityKeyPrivate }
}
function rSession(r: R, end: number): ISession {
    let sessionVersion: number | null = null
    let localIdentityPublic: Uint8Array | null = null
    let remoteIdentityPublic: Uint8Array | null = null
    let rootKey: Uint8Array | null = null
    let previousCounter: number | null = null
    let senderChain: IChain | null = null
    const receiverChains: IChain[] = []
    let pendingKeyExchange: IKex | null = null
    let pendingPreKey: IPre | null = null
    let remoteRegistrationId: number | null = null
    let localRegistrationId: number | null = null
    let needsRefresh: boolean | null = null
    let aliceBaseKey: Uint8Array | null = null
    while (r.pos < end) {
        const t = r.u32()
        if (t === 8) sessionVersion = r.u32()
        else if (t === 18) localIdentityPublic = r.bytes()
        else if (t === 26) remoteIdentityPublic = r.bytes()
        else if (t === 34) rootKey = r.bytes()
        else if (t === 40) previousCounter = r.u32()
        else if (t === 50) senderChain = rChain(r, r.sub())
        else if (t === 58) receiverChains.push(rChain(r, r.sub()))
        else if (t === 66) pendingKeyExchange = rKex(r, r.sub())
        else if (t === 74) pendingPreKey = rPre(r, r.sub())
        else if (t === 80) remoteRegistrationId = r.u32()
        else if (t === 88) localRegistrationId = r.u32()
        else if (t === 96) needsRefresh = r.u32() !== 0
        else if (t === 106) aliceBaseKey = r.bytes()
        else throw bad(t)
    }
    return { sessionVersion, localIdentityPublic, remoteIdentityPublic, rootKey, previousCounter, senderChain, receiverChains, pendingKeyExchange, pendingPreKey, remoteRegistrationId, localRegistrationId, needsRefresh, aliceBaseKey }
}
function read(b: Uint8Array): IRec {
    const r = new R(b)
    let currentSession: ISession | null = null
    const previousSessions: ISession[] = []
    while (r.pos < b.length) {
        const t = r.u32()
        if (t === 10) currentSession = rSession(r, r.sub())
        else if (t === 18) previousSessions.push(rSession(r, r.sub()))
        else throw bad(t)
    }
    return { currentSession, previousSessions }
}
export function labEncode(m: IRec): Uint8Array {
    nEnc += 1
    const out = write(m)
    if (CHECK) {
        let ref = refEncode(m)
        if (PLANT) ref = refEncode(plant(ref))
        same(out, ref, 'encode')
    }
    note()
    return out
}
export function labDecode(b: Uint8Array): IRec {
    nDec += 1
    const out = read(b)
    if (CHECK) {
        const ref: any = PLANT ? plant(b) : (proto.RecordStructure as any).decode(b)
        same(refEncode(out), refEncode(ref), 'decode')
    }
    note()
    return out
}
