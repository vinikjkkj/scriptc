// lab arm E (never lands): the es5mix2 form (lab/cpucore-loop tests/bench/harness/ceil/es5mix2.ts): Reader, Writer, Op and State with typed fields,
// method parameters and messages untyped, the generated message constructors kept
import { proto } from '@proto'
const ARM = 'd'
const REPLACE = process.env.LABCODEC_REPLACE === '1'
let leaving = false
const LEAVE = new Error('lab: leave')
function leave(): Error {
  leaving = true
  return LEAVE
}
let nLeft = 0
const CHECK = process.env.LABCODEC_CHECK === '1'
const PLANT = process.env.LABCODEC_PLANT === '1'
let nEnc = 0
let nDec = 0
let nChk = 0
let nBad = 0
function note(): void {
    if (CHECK || ((nEnc + nDec) & 15) === 1) console.error(`LABCODEC ${ARM} enc=${nEnc} dec=${nDec} left=${nLeft} chk=${nChk} bad=${nBad}`)
}
// the generated functions, taken before the two entries are replaced below: the call sites in encoding.ts stay exactly as zapo wrote them
// installed at the first call, not at module start: on REST this module runs before the generated one has its namespace
let holder: any = null
let origEncode: any = null
let origDecode: any = null
function refEncode(m: any): Uint8Array {
    return origEncode(m).finish()
}
function plant(bytes: Uint8Array): any {
    const p: any = origDecode(bytes)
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
type Fn = (val: any, buf: any, pos: any) => void
function noop(_val: any, _buf: any, _pos: any): void {}
function writeByte(val: any, buf: any, pos: any): void {
  buf[pos] = val & 255
}
function writeVarint32(val: any, buf: any, pos: any): void {
  let v: number = val
  let p: number = pos
  while (v > 127) {
    buf[p++] = (v & 127) | 128
    v >>>= 7
  }
  buf[p] = v
}
function writeBytes(val: any, buf: any, pos: any): void {
  buf.set(val, pos)
}
let alloc: (n: number) => Uint8Array = (n) => new Uint8Array(n)
alloc = (n) => Buffer.allocUnsafe(n)
class Op {
  fn: Fn
  len: number
  next: Op | null = null
  val: any
  constructor(fn: Fn, len: any, val: any) {
    this.fn = fn
    this.len = typeof len === 'number' ? len : 0
    this.val = val
  }
}
class VarintOp extends Op {
  constructor(len: any, val: any) {
    super(writeVarint32, len, val)
  }
}
class State {
  head: Op
  tail: Op
  len: number
  next: State | null
  constructor(w: Writer) {
    this.head = w.head
    this.tail = w.tail
    this.len = w.len
    this.next = w.states
  }
}
class Writer {
  len = 0
  head: Op = new Op(noop, 0, 0)
  tail: Op
  states: State | null = null
  constructor() {
    this.tail = this.head
  }
  push(fn: Fn, len: any, val: any): Writer {
    if (typeof len !== 'number') throw new TypeError('len')
    this.tail = this.tail.next = new Op(fn, len, val)
    this.len += len
    return this
  }
  uint32(value: any): Writer {
    const v: number = value >>> 0
    this.len += (this.tail = this.tail.next = new VarintOp(v < 128 ? 1 : v < 16384 ? 2 : v < 2097152 ? 3 : v < 268435456 ? 4 : 5, v)).len
    return this
  }
  int32(value: any): Writer {
    const v: number = value | 0
    if (v < 0) throw new Error("lab: negative int32")
    return this.uint32(v)
  }
  bool(value: any): Writer {
    return this.push(writeByte, 1, value ? 1 : 0)
  }
  bytes(value: any): Writer {
    const len: number = value.length >>> 0
    if (!len) return this.push(writeByte, 1, 0)
    return this.uint32(len).push(writeBytes, len, value)
  }
  fork(): Writer {
    this.states = new State(this)
    this.head = this.tail = new Op(noop, 0, 0)
    this.len = 0
    return this
  }
  reset(): Writer {
    const s = this.states
    if (s !== null) {
      this.head = s.head
      this.tail = s.tail
      this.len = s.len
      this.states = s.next
    } else {
      this.head = this.tail = new Op(noop, 0, 0)
      this.len = 0
    }
    return this
  }
  ldelim(): Writer {
    const head = this.head
    const tail = this.tail
    const len = this.len
    this.reset().uint32(len)
    if (len) {
      this.tail.next = head.next
      this.tail = tail
      this.len += len
    }
    return this
  }
  finish(): Uint8Array {
    let op = this.head.next
    const buf = alloc(this.len)
    let pos = 0
    while (op !== null) {
      op.fn(op.val, buf, pos)
      pos += op.len
      op = op.next
    }
    return buf
  }
}
class BufferWriter extends Writer {
  override bytes(value: any): Writer {
    const len: number = value.length >>> 0
    this.uint32(len)
    if (len) this.push(writeBytes, len, value)
    return this
  }
}
class Reader {
  buf: Uint8Array
  pos = 0
  len: number
  constructor(buf: any) {
    if (!(buf instanceof Uint8Array)) throw new Error('illegal buffer')
    this.buf = buf
    this.len = buf.length
  }
  uint32(): number {
    const b = this.buf
    let p = this.pos
    if (p >= this.len) throw leave()
    let v = (b[p] & 127) >>> 0
    if (b[p++] < 128) {
      this.pos = p
      return v
    }
    let s = 7
    for (;;) {
      v = (v | ((b[p] & 127) << s)) >>> 0
      if (b[p++] < 128) {
        this.pos = p
        return v
      }
      s += 7
      if (p >= this.len || s > 28) throw leave()
    }
  }
  bytes(): Uint8Array {
    const n = this.uint32()
    const s = this.pos
    if (s + n > this.len) throw leave()
    this.pos = s + n
    return this.buf.subarray(s, s + n)
  }
}
class BufferReader extends Reader {
  override bytes(): Uint8Array {
    const n = this.uint32()
    const s = this.pos
    if (s + n > this.len) throw leave()
    this.pos = s + n
    return this.buf.subarray(s, Math.min(s + n, this.len))
  }
}
function encodeChainKey(m: any, w: Writer): Writer {
  if (null != m.index && Object.prototype.hasOwnProperty.call(m, 'index')) w.uint32(8).uint32(m.index as number)
  if (null != m.key && Object.prototype.hasOwnProperty.call(m, 'key')) w.uint32(18).bytes(m.key as Uint8Array)
  return w
}
function decodeChainKey(r: Reader, len: number): any {
  const end = r.pos + len
  const m: any = holder.labNew_ChainKey()
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag >>> 3) {
      case 1:
        if ((tag & 7) !== 0) throw leave()
        m.index = r.uint32()
        m._index = 'index'
        break
      case 2:
        if ((tag & 7) !== 2) throw leave()
        m.key = r.bytes()
        m._key = 'key'
        break
      default:
        throw leave()
    }
  }
  return m
}
function encodeMessageKey(m: any, w: Writer): Writer {
  if (null != m.index && Object.prototype.hasOwnProperty.call(m, 'index')) w.uint32(8).uint32(m.index as number)
  if (null != m.cipherKey && Object.prototype.hasOwnProperty.call(m, 'cipherKey')) w.uint32(18).bytes(m.cipherKey as Uint8Array)
  if (null != m.macKey && Object.prototype.hasOwnProperty.call(m, 'macKey')) w.uint32(26).bytes(m.macKey as Uint8Array)
  if (null != m.iv && Object.prototype.hasOwnProperty.call(m, 'iv')) w.uint32(34).bytes(m.iv as Uint8Array)
  return w
}
function decodeMessageKey(r: Reader, len: number): any {
  const end = r.pos + len
  const m: any = holder.labNew_MessageKey()
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag >>> 3) {
      case 1:
        if ((tag & 7) !== 0) throw leave()
        m.index = r.uint32()
        m._index = 'index'
        break
      case 2:
        if ((tag & 7) !== 2) throw leave()
        m.cipherKey = r.bytes()
        m._cipherKey = 'cipherKey'
        break
      case 3:
        if ((tag & 7) !== 2) throw leave()
        m.macKey = r.bytes()
        m._macKey = 'macKey'
        break
      case 4:
        if ((tag & 7) !== 2) throw leave()
        m.iv = r.bytes()
        m._iv = 'iv'
        break
      default:
        throw leave()
    }
  }
  return m
}
function encodeChain(m: any, w: Writer): Writer {
  if (null != m.senderRatchetKey && Object.prototype.hasOwnProperty.call(m, 'senderRatchetKey')) w.uint32(10).bytes(m.senderRatchetKey as Uint8Array)
  if (null != m.senderRatchetKeyPrivate && Object.prototype.hasOwnProperty.call(m, 'senderRatchetKeyPrivate')) w.uint32(18).bytes(m.senderRatchetKeyPrivate as Uint8Array)
  if (null != m.chainKey && Object.prototype.hasOwnProperty.call(m, 'chainKey')) encodeChainKey(m.chainKey, w.uint32(26).fork()).ldelim()
  if (null != m.messageKeys && m.messageKeys.length) for (let i = 0; i < m.messageKeys.length; ++i) encodeMessageKey(m.messageKeys[i], w.uint32(34).fork()).ldelim()
  return w
}
function decodeChain(r: Reader, len: number): any {
  const end = r.pos + len
  const m: any = holder.labNew_Chain()
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag >>> 3) {
      case 1:
        if ((tag & 7) !== 2) throw leave()
        m.senderRatchetKey = r.bytes()
        m._senderRatchetKey = 'senderRatchetKey'
        break
      case 2:
        if ((tag & 7) !== 2) throw leave()
        m.senderRatchetKeyPrivate = r.bytes()
        m._senderRatchetKeyPrivate = 'senderRatchetKeyPrivate'
        break
      case 3:
        if ((tag & 7) !== 2) throw leave()
        if (Object.prototype.hasOwnProperty.call(m, 'chainKey')) throw leave()
        m.chainKey = decodeChainKey(r, r.uint32())
        m._chainKey = 'chainKey'
        break
      case 4:
        if ((tag & 7) !== 2) throw leave()
        if (!(m.messageKeys && m.messageKeys.length)) m.messageKeys = []
        m.messageKeys.push(decodeMessageKey(r, r.uint32()))
        break
      default:
        throw leave()
    }
  }
  return m
}
function encodePendingPreKey(m: any, w: Writer): Writer {
  if (null != m.preKeyId && Object.prototype.hasOwnProperty.call(m, 'preKeyId')) w.uint32(8).uint32(m.preKeyId as number)
  if (null != m.baseKey && Object.prototype.hasOwnProperty.call(m, 'baseKey')) w.uint32(18).bytes(m.baseKey as Uint8Array)
  if (null != m.signedPreKeyId && Object.prototype.hasOwnProperty.call(m, 'signedPreKeyId')) w.uint32(24).int32(m.signedPreKeyId as number)
  if (null != m.kyberPreKeyId && Object.prototype.hasOwnProperty.call(m, 'kyberPreKeyId')) w.uint32(32).uint32(m.kyberPreKeyId as number)
  if (null != m.kyberCiphertext && Object.prototype.hasOwnProperty.call(m, 'kyberCiphertext')) w.uint32(42).bytes(m.kyberCiphertext as Uint8Array)
  return w
}
function decodePendingPreKey(r: Reader, len: number): any {
  const end = r.pos + len
  const m: any = holder.labNew_PendingPreKey()
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag >>> 3) {
      case 1:
        if ((tag & 7) !== 0) throw leave()
        m.preKeyId = r.uint32()
        m._preKeyId = 'preKeyId'
        break
      case 2:
        if ((tag & 7) !== 2) throw leave()
        m.baseKey = r.bytes()
        m._baseKey = 'baseKey'
        break
      case 3:
        if ((tag & 7) !== 0) throw leave()
        m.signedPreKeyId = r.uint32() | 0
        m._signedPreKeyId = 'signedPreKeyId'
        break
      case 4:
        if ((tag & 7) !== 0) throw leave()
        m.kyberPreKeyId = r.uint32()
        m._kyberPreKeyId = 'kyberPreKeyId'
        break
      case 5:
        if ((tag & 7) !== 2) throw leave()
        m.kyberCiphertext = r.bytes()
        m._kyberCiphertext = 'kyberCiphertext'
        break
      default:
        throw leave()
    }
  }
  return m
}
function encodePendingKeyExchange(m: any, w: Writer): Writer {
  if (null != m.sequence && Object.prototype.hasOwnProperty.call(m, 'sequence')) w.uint32(8).uint32(m.sequence as number)
  if (null != m.localBaseKey && Object.prototype.hasOwnProperty.call(m, 'localBaseKey')) w.uint32(18).bytes(m.localBaseKey as Uint8Array)
  if (null != m.localBaseKeyPrivate && Object.prototype.hasOwnProperty.call(m, 'localBaseKeyPrivate')) w.uint32(26).bytes(m.localBaseKeyPrivate as Uint8Array)
  if (null != m.localRatchetKey && Object.prototype.hasOwnProperty.call(m, 'localRatchetKey')) w.uint32(34).bytes(m.localRatchetKey as Uint8Array)
  if (null != m.localRatchetKeyPrivate && Object.prototype.hasOwnProperty.call(m, 'localRatchetKeyPrivate')) w.uint32(42).bytes(m.localRatchetKeyPrivate as Uint8Array)
  if (null != m.localIdentityKey && Object.prototype.hasOwnProperty.call(m, 'localIdentityKey')) w.uint32(58).bytes(m.localIdentityKey as Uint8Array)
  if (null != m.localIdentityKeyPrivate && Object.prototype.hasOwnProperty.call(m, 'localIdentityKeyPrivate')) w.uint32(66).bytes(m.localIdentityKeyPrivate as Uint8Array)
  return w
}
function decodePendingKeyExchange(r: Reader, len: number): any {
  const end = r.pos + len
  const m: any = holder.labNew_PendingKeyExchange()
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag >>> 3) {
      case 1:
        if ((tag & 7) !== 0) throw leave()
        m.sequence = r.uint32()
        m._sequence = 'sequence'
        break
      case 2:
        if ((tag & 7) !== 2) throw leave()
        m.localBaseKey = r.bytes()
        m._localBaseKey = 'localBaseKey'
        break
      case 3:
        if ((tag & 7) !== 2) throw leave()
        m.localBaseKeyPrivate = r.bytes()
        m._localBaseKeyPrivate = 'localBaseKeyPrivate'
        break
      case 4:
        if ((tag & 7) !== 2) throw leave()
        m.localRatchetKey = r.bytes()
        m._localRatchetKey = 'localRatchetKey'
        break
      case 5:
        if ((tag & 7) !== 2) throw leave()
        m.localRatchetKeyPrivate = r.bytes()
        m._localRatchetKeyPrivate = 'localRatchetKeyPrivate'
        break
      case 7:
        if ((tag & 7) !== 2) throw leave()
        m.localIdentityKey = r.bytes()
        m._localIdentityKey = 'localIdentityKey'
        break
      case 8:
        if ((tag & 7) !== 2) throw leave()
        m.localIdentityKeyPrivate = r.bytes()
        m._localIdentityKeyPrivate = 'localIdentityKeyPrivate'
        break
      default:
        throw leave()
    }
  }
  return m
}
function encodeSession(m: any, w: Writer): Writer {
  if (null != m.sessionVersion && Object.prototype.hasOwnProperty.call(m, 'sessionVersion')) w.uint32(8).uint32(m.sessionVersion as number)
  if (null != m.localIdentityPublic && Object.prototype.hasOwnProperty.call(m, 'localIdentityPublic')) w.uint32(18).bytes(m.localIdentityPublic as Uint8Array)
  if (null != m.remoteIdentityPublic && Object.prototype.hasOwnProperty.call(m, 'remoteIdentityPublic')) w.uint32(26).bytes(m.remoteIdentityPublic as Uint8Array)
  if (null != m.rootKey && Object.prototype.hasOwnProperty.call(m, 'rootKey')) w.uint32(34).bytes(m.rootKey as Uint8Array)
  if (null != m.previousCounter && Object.prototype.hasOwnProperty.call(m, 'previousCounter')) w.uint32(40).uint32(m.previousCounter as number)
  if (null != m.senderChain && Object.prototype.hasOwnProperty.call(m, 'senderChain')) encodeChain(m.senderChain, w.uint32(50).fork()).ldelim()
  if (null != m.receiverChains && m.receiverChains.length) for (let i = 0; i < m.receiverChains.length; ++i) encodeChain(m.receiverChains[i], w.uint32(58).fork()).ldelim()
  if (null != m.pendingKeyExchange && Object.prototype.hasOwnProperty.call(m, 'pendingKeyExchange')) encodePendingKeyExchange(m.pendingKeyExchange, w.uint32(66).fork()).ldelim()
  if (null != m.pendingPreKey && Object.prototype.hasOwnProperty.call(m, 'pendingPreKey')) encodePendingPreKey(m.pendingPreKey, w.uint32(74).fork()).ldelim()
  if (null != m.remoteRegistrationId && Object.prototype.hasOwnProperty.call(m, 'remoteRegistrationId')) w.uint32(80).uint32(m.remoteRegistrationId as number)
  if (null != m.localRegistrationId && Object.prototype.hasOwnProperty.call(m, 'localRegistrationId')) w.uint32(88).uint32(m.localRegistrationId as number)
  if (null != m.needsRefresh && Object.prototype.hasOwnProperty.call(m, 'needsRefresh')) w.uint32(96).bool(m.needsRefresh as boolean)
  if (null != m.aliceBaseKey && Object.prototype.hasOwnProperty.call(m, 'aliceBaseKey')) w.uint32(106).bytes(m.aliceBaseKey as Uint8Array)
  return w
}
function decodeSession(r: Reader, len: number): any {
  const end = r.pos + len
  const m: any = holder.labNew_Session()
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag >>> 3) {
      case 1:
        if ((tag & 7) !== 0) throw leave()
        m.sessionVersion = r.uint32()
        m._sessionVersion = 'sessionVersion'
        break
      case 2:
        if ((tag & 7) !== 2) throw leave()
        m.localIdentityPublic = r.bytes()
        m._localIdentityPublic = 'localIdentityPublic'
        break
      case 3:
        if ((tag & 7) !== 2) throw leave()
        m.remoteIdentityPublic = r.bytes()
        m._remoteIdentityPublic = 'remoteIdentityPublic'
        break
      case 4:
        if ((tag & 7) !== 2) throw leave()
        m.rootKey = r.bytes()
        m._rootKey = 'rootKey'
        break
      case 5:
        if ((tag & 7) !== 0) throw leave()
        m.previousCounter = r.uint32()
        m._previousCounter = 'previousCounter'
        break
      case 6:
        if ((tag & 7) !== 2) throw leave()
        if (Object.prototype.hasOwnProperty.call(m, 'senderChain')) throw leave()
        m.senderChain = decodeChain(r, r.uint32())
        m._senderChain = 'senderChain'
        break
      case 7:
        if ((tag & 7) !== 2) throw leave()
        if (!(m.receiverChains && m.receiverChains.length)) m.receiverChains = []
        m.receiverChains.push(decodeChain(r, r.uint32()))
        break
      case 8:
        if ((tag & 7) !== 2) throw leave()
        if (Object.prototype.hasOwnProperty.call(m, 'pendingKeyExchange')) throw leave()
        m.pendingKeyExchange = decodePendingKeyExchange(r, r.uint32())
        m._pendingKeyExchange = 'pendingKeyExchange'
        break
      case 9:
        if ((tag & 7) !== 2) throw leave()
        if (Object.prototype.hasOwnProperty.call(m, 'pendingPreKey')) throw leave()
        m.pendingPreKey = decodePendingPreKey(r, r.uint32())
        m._pendingPreKey = 'pendingPreKey'
        break
      case 10:
        if ((tag & 7) !== 0) throw leave()
        m.remoteRegistrationId = r.uint32()
        m._remoteRegistrationId = 'remoteRegistrationId'
        break
      case 11:
        if ((tag & 7) !== 0) throw leave()
        m.localRegistrationId = r.uint32()
        m._localRegistrationId = 'localRegistrationId'
        break
      case 12:
        if ((tag & 7) !== 0) throw leave()
        m.needsRefresh = r.uint32() !== 0
        m._needsRefresh = 'needsRefresh'
        break
      case 13:
        if ((tag & 7) !== 2) throw leave()
        m.aliceBaseKey = r.bytes()
        m._aliceBaseKey = 'aliceBaseKey'
        break
      default:
        throw leave()
    }
  }
  return m
}
function encodeRec(m: any, w: Writer): Writer {
  if (null != m.currentSession && Object.prototype.hasOwnProperty.call(m, 'currentSession')) encodeSession(m.currentSession, w.uint32(10).fork()).ldelim()
  if (null != m.previousSessions && m.previousSessions.length) for (let i = 0; i < m.previousSessions.length; ++i) encodeSession(m.previousSessions[i], w.uint32(18).fork()).ldelim()
  return w
}
function decodeRec(r: Reader, len: number): any {
  const end = r.pos + len
  const m: any = holder.labNew_Rec()
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag >>> 3) {
      case 1:
        if ((tag & 7) !== 2) throw leave()
        if (Object.prototype.hasOwnProperty.call(m, 'currentSession')) throw leave()
        m.currentSession = decodeSession(r, r.uint32())
        m._currentSession = 'currentSession'
        break
      case 2:
        if ((tag & 7) !== 2) throw leave()
        if (!(m.previousSessions && m.previousSessions.length)) m.previousSessions = []
        m.previousSessions.push(decodeSession(r, r.uint32()))
        break
      default:
        throw leave()
    }
  }
  return m
}
const write = (m: any): Uint8Array => encodeRec(m, new BufferWriter()).finish()
const read = (b: Uint8Array): any => decodeRec(new BufferReader(b), b.length)
// the guard: constructors, prototypes and functions of the tree as they were at the first call, compared at every root call
const CTORS = (): any[] => {
  const R: any = proto.RecordStructure as any
  const S: any = (proto as any).SessionStructure
  return [R, S, S.Chain, S.Chain.ChainKey, S.Chain.MessageKey, S.PendingPreKey, S.PendingKeyExchange]
}
const FNS = (): any[] => {
  const R: any = proto.RecordStructure as any
  const S: any = (proto as any).SessionStructure
  const c: any = [R, S, S.Chain, S.Chain.ChainKey, S.Chain.MessageKey, S.PendingPreKey, S.PendingKeyExchange]
  const P: any = R.labReader
  const B: any = R.labBufferReader
  const pp: any = P.prototype
  const bp: any = B.prototype
  return [
    c[0], c[1], c[2], c[3], c[4], c[5], c[6],
    c[0].decode, c[1].decode, c[2].decode, c[3].decode, c[4].decode, c[5].decode, c[6].decode,
    P.create, P.recursionLimit, P.discardUnknown, pp.uint32, pp.int32, pp.bool, pp.bytes, pp.tag, pp.skipType, pp.raw,
    bp.uint32, bp.bytes, bp.raw, bp._slice,
    c[0].decode, c[1].decode, P.create
  ]
}
// the prototypes are held one per variable: a prototype stored in an array or object is refused (SC1101) in the whole bench program
let q0: any, q1: any, q2: any, q3: any, q4: any, q5: any, q6: any, qb: any
function holdProtos(): void {
  const c: any = CTORS()
  q0 = c[0].prototype; q1 = c[1].prototype; q2 = c[2].prototype; q3 = c[3].prototype
  q4 = c[4].prototype; q5 = c[5].prototype; q6 = c[6].prototype
  qb = (proto.RecordStructure as any).labBufferReader.prototype
}
function protosAsMade(): boolean {
  const c: any = CTORS()
  return (
    c[0].prototype === q0 && c[1].prototype === q1 && c[2].prototype === q2 && c[3].prototype === q3 &&
    c[4].prototype === q4 && c[5].prototype === q5 && c[6].prototype === q6 &&
    (proto.RecordStructure as any).labBufferReader.prototype === qb
  )
}
let made: any[] = []
function asMade(): boolean {
  const now = FNS()
  for (let i = 0; i < made.length; ++i) if (now[i] !== made[i]) return false
  return protosAsMade()
}
// the counted guard: own-property lookups by name on the session prototypes, as many per root call as stage 1 counts
const GN: string[] = ['currentSession', 'previousSessions', 'sessionVersion', 'rootKey', 'senderChain', 'receiverChains', 'chainKey', 'messageKeys',
  'index', 'cipherKey', 'macKey', 'iv', '$unknowns', 'key', 'preKeyId', 'baseKey']
const DECODE_LOOKUPS = 216
const ENCODE_LOOKUPS = 158
let g0: any, g1: any, g2: any, g3: any, g4: any, g5: any, g6: any
let wantDec = -1
let wantEnc = -1
function lookups(n: number): number {
  let c = 0
  for (let i = 0; i < n; ++i) {
    const k = i % 7
    const o: any = k === 0 ? g0 : k === 1 ? g1 : k === 2 ? g2 : k === 3 ? g3 : k === 4 ? g4 : k === 5 ? g5 : g6
    if (Object.prototype.hasOwnProperty.call(o, GN[i % 16])) c++
  }
  return c
}
// cost of one stand-in lookup, asked for by the environment; the control loop picks the same object and name and asks nothing
function emptyLookups(n: number): number {
  let c = 0
  for (let i = 0; i < n; ++i) {
    const k = i % 7
    const o: any = k === 0 ? g0 : k === 1 ? g1 : k === 2 ? g2 : k === 3 ? g3 : k === 4 ? g4 : k === 5 ? g5 : g6
    if (o !== GN[i % 16]) c++
  }
  return c
}
function lookupNs(): void {
  const calls = 20000
  for (let round = 0; round < 3; ++round) {
    let a = 0
    const t0 = performance.now()
    for (let i = 0; i < calls; ++i) a += lookups(DECODE_LOOKUPS)
    const t1 = performance.now()
    let b = 0
    for (let i = 0; i < calls; ++i) b += emptyLookups(DECODE_LOOKUPS)
    const t2 = performance.now()
    const n = calls * DECODE_LOOKUPS
    console.error(`LABLOOKNS round=${round} lookups=${n} full_ns=${((t1 - t0) * 1e6) / n} empty_ns=${((t2 - t1) * 1e6) / n} hits=${a} empty_hits=${b}`)
  }
}
function holdGuard(): void {
  const R: any = proto.RecordStructure as any
  const S: any = (proto as any).SessionStructure
  g0 = R.prototype; g1 = S.prototype; g2 = S.Chain.prototype; g3 = S.Chain.ChainKey.prototype
  g4 = S.Chain.MessageKey.prototype; g5 = S.PendingPreKey.prototype; g6 = S.PendingKeyExchange.prototype
  wantDec = lookups(DECODE_LOOKUPS)
  wantEnc = lookups(ENCODE_LOOKUPS)
  console.error(`LABLOOKUPS decode=${DECODE_LOOKUPS} encode=${ENCODE_LOOKUPS} found=${wantDec}/${wantEnc}`)
  if (process.env['LABLOOKNS'] === '1') lookupNs()
}
export function labInstall(): void {
  if (holder !== null) return
  holder = proto.RecordStructure as any
  origEncode = holder.encode
  origDecode = holder.decode
  const native = (b: any): any => {
    nDec += 1
    if (!(b instanceof Uint8Array) || !asMade() || lookups(DECODE_LOOKUPS) !== wantDec) {
      nLeft += 1
      note()
      return origDecode(b)
    }
    let out: any
    try {
      out = read(b as Uint8Array)
    } catch (e: any) {
      if (!leaving) throw e
      leaving = false
      nLeft += 1
      note()
      return origDecode(b)
    }
    if (CHECK) {
      const ref: any = PLANT ? plant(b as Uint8Array) : origDecode(b)
      same(refEncode(out), refEncode(ref), 'decode')
      same(Buffer.from(JSON.stringify(out)), Buffer.from(JSON.stringify(ref)), 'keys')
    }
    note()
    return out
  }
  holder.decode = native
  holder.labReader.create(Buffer.alloc(0)) // the create function replaces itself on its first use
  made = FNS()
  holdGuard()
  holdProtos()
  if (REPLACE) {
    const S: any = (proto as any).SessionStructure
    const old: any = S.decode
    S.decode = (a: any, b: any, c: any, d: any, e: any): any => old(a, b, c, d, e)
  }
  console.error(`LABGUARD ${made.length + 8} values, ${CTORS().length} types, replaced=${REPLACE ? 1 : 0}`)
}
