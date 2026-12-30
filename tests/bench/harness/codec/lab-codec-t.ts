// lab arm E (never lands): the es5mix2 form (lab/cpucore-loop tests/bench/harness/ceil/es5mix2.ts): Reader, Writer, Op and State with typed fields,
// method parameters and messages untyped, the generated message constructors kept
import { proto, type Proto } from '@proto'
const ARM = 't'
const CHECK = process.env.LABCODEC_CHECK === '1'
const PLANT = process.env.LABCODEC_PLANT === '1'
let nEnc = 0
let nDec = 0
let nChk = 0
let nBad = 0
let nFall = 0
function note(): void {
    if (CHECK || ((nEnc + nDec) & 15) === 1) console.error(`LABCODEC ${ARM} enc=${nEnc} dec=${nDec} chk=${nChk} bad=${nBad} fall=${nFall}`)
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
interface TRec extends Proto.IRecordStructure {
  _currentSession?: string
}
interface TSession extends Proto.ISessionStructure {
  _aliceBaseKey?: string
  _localIdentityPublic?: string
  _localRegistrationId?: string
  _needsRefresh?: string
  _pendingKeyExchange?: string
  _pendingPreKey?: string
  _previousCounter?: string
  _remoteIdentityPublic?: string
  _remoteRegistrationId?: string
  _rootKey?: string
  _senderChain?: string
  _sessionVersion?: string
}
interface TChain extends Proto.SessionStructure.IChain {
  _chainKey?: string
  _senderRatchetKey?: string
  _senderRatchetKeyPrivate?: string
}
interface TChainKey extends Proto.SessionStructure.Chain.IChainKey {
  _index?: string
  _key?: string
}
interface TMessageKey extends Proto.SessionStructure.Chain.IMessageKey {
  _cipherKey?: string
  _index?: string
  _iv?: string
  _macKey?: string
}
interface TPendingPreKey extends Proto.SessionStructure.IPendingPreKey {
  _baseKey?: string
  _kyberCiphertext?: string
  _kyberPreKeyId?: string
  _preKeyId?: string
  _signedPreKeyId?: string
}
interface TPendingKeyExchange extends Proto.SessionStructure.IPendingKeyExchange {
  _localBaseKey?: string
  _localBaseKeyPrivate?: string
  _localIdentityKey?: string
  _localIdentityKeyPrivate?: string
  _localRatchetKey?: string
  _localRatchetKeyPrivate?: string
  _sequence?: string
}
function viewChainKey(h: any): TChainKey {
  return h
}
function viewMessageKey(h: any): TMessageKey {
  return h
}
function viewChain(h: any): TChain {
  return h
}
function viewPendingPreKey(h: any): TPendingPreKey {
  return h
}
function viewPendingKeyExchange(h: any): TPendingKeyExchange {
  return h
}
function viewSession(h: any): TSession {
  return h
}
function viewRec(h: any): TRec {
  return h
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
  uint32(value: number): Writer {
    const v: number = value >>> 0
    this.len += (this.tail = this.tail.next = new VarintOp(v < 128 ? 1 : v < 16384 ? 2 : v < 2097152 ? 3 : v < 268435456 ? 4 : 5, v)).len
    return this
  }
  int32(value: number): Writer {
    const v: number = value | 0
    if (v < 0) throw new Error("lab: negative int32")
    return this.uint32(v)
  }
  bool(value: boolean): Writer {
    return this.push(writeByte, 1, value ? 1 : 0)
  }
  bytes(value: Uint8Array): Writer {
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
  override bytes(value: Uint8Array): Writer {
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
    }
  }
  bytes(): Uint8Array {
    const n = this.uint32()
    const s = this.pos
    this.pos = s + n
    return this.buf.subarray(s, s + n)
  }
}
class BufferReader extends Reader {
  override bytes(): Uint8Array {
    const n = this.uint32()
    const s = this.pos
    this.pos = s + n
    return this.buf.subarray(s, Math.min(s + n, this.len))
  }
}
function encodeChainKey(m: TChainKey, w: Writer): Writer {
  if (null != m.index && Object.prototype.hasOwnProperty.call(m, 'index')) w.uint32(8).uint32(m.index as number)
  if (null != m.key && Object.prototype.hasOwnProperty.call(m, 'key')) w.uint32(18).bytes(m.key as Uint8Array)
  return w
}
function decodeChainKey(r: Reader, len: number): TChainKey {
  const end = r.pos + len
  const m = viewChainKey(holder.labNew_ChainKey())
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag >>> 3) {
      case 1:
        m.index = r.uint32()
        m._index = 'index'
        break
      case 2:
        m.key = r.bytes()
        m._key = 'key'
        break
      default:
        throw new Error('lab: tag ' + tag)
    }
  }
  return m
}
function encodeMessageKey(m: TMessageKey, w: Writer): Writer {
  if (null != m.index && Object.prototype.hasOwnProperty.call(m, 'index')) w.uint32(8).uint32(m.index as number)
  if (null != m.cipherKey && Object.prototype.hasOwnProperty.call(m, 'cipherKey')) w.uint32(18).bytes(m.cipherKey as Uint8Array)
  if (null != m.macKey && Object.prototype.hasOwnProperty.call(m, 'macKey')) w.uint32(26).bytes(m.macKey as Uint8Array)
  if (null != m.iv && Object.prototype.hasOwnProperty.call(m, 'iv')) w.uint32(34).bytes(m.iv as Uint8Array)
  return w
}
function decodeMessageKey(r: Reader, len: number): TMessageKey {
  const end = r.pos + len
  const m = viewMessageKey(holder.labNew_MessageKey())
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag >>> 3) {
      case 1:
        m.index = r.uint32()
        m._index = 'index'
        break
      case 2:
        m.cipherKey = r.bytes()
        m._cipherKey = 'cipherKey'
        break
      case 3:
        m.macKey = r.bytes()
        m._macKey = 'macKey'
        break
      case 4:
        m.iv = r.bytes()
        m._iv = 'iv'
        break
      default:
        throw new Error('lab: tag ' + tag)
    }
  }
  return m
}
function encodeChain(m: TChain, w: Writer): Writer {
  if (null != m.senderRatchetKey && Object.prototype.hasOwnProperty.call(m, 'senderRatchetKey')) w.uint32(10).bytes(m.senderRatchetKey as Uint8Array)
  if (null != m.senderRatchetKeyPrivate && Object.prototype.hasOwnProperty.call(m, 'senderRatchetKeyPrivate')) w.uint32(18).bytes(m.senderRatchetKeyPrivate as Uint8Array)
  if (null != m.chainKey && Object.prototype.hasOwnProperty.call(m, 'chainKey')) encodeChainKey(m.chainKey, w.uint32(26).fork()).ldelim()
  if (null != m.messageKeys && m.messageKeys.length) for (let i = 0; i < m.messageKeys.length; ++i) encodeMessageKey(m.messageKeys[i], w.uint32(34).fork()).ldelim()
  return w
}
function decodeChain(r: Reader, len: number): TChain {
  const end = r.pos + len
  const m = viewChain(holder.labNew_Chain())
  const keys: TMessageKey[] = []
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag >>> 3) {
      case 1:
        m.senderRatchetKey = r.bytes()
        m._senderRatchetKey = 'senderRatchetKey'
        break
      case 2:
        m.senderRatchetKeyPrivate = r.bytes()
        m._senderRatchetKeyPrivate = 'senderRatchetKeyPrivate'
        break
      case 3:
        m.chainKey = decodeChainKey(r, r.uint32())
        m._chainKey = 'chainKey'
        break
      case 4:
        keys.push(decodeMessageKey(r, r.uint32()))
        break
      default:
        throw new Error('lab: tag ' + tag)
    }
  }
  if (keys.length) m.messageKeys = keys
  return m
}
function encodePendingPreKey(m: TPendingPreKey, w: Writer): Writer {
  if (null != m.preKeyId && Object.prototype.hasOwnProperty.call(m, 'preKeyId')) w.uint32(8).uint32(m.preKeyId as number)
  if (null != m.baseKey && Object.prototype.hasOwnProperty.call(m, 'baseKey')) w.uint32(18).bytes(m.baseKey as Uint8Array)
  if (null != m.signedPreKeyId && Object.prototype.hasOwnProperty.call(m, 'signedPreKeyId')) w.uint32(24).int32(m.signedPreKeyId as number)
  if (null != m.kyberPreKeyId && Object.prototype.hasOwnProperty.call(m, 'kyberPreKeyId')) w.uint32(32).uint32(m.kyberPreKeyId as number)
  if (null != m.kyberCiphertext && Object.prototype.hasOwnProperty.call(m, 'kyberCiphertext')) w.uint32(42).bytes(m.kyberCiphertext as Uint8Array)
  return w
}
function decodePendingPreKey(r: Reader, len: number): TPendingPreKey {
  const end = r.pos + len
  const m = viewPendingPreKey(holder.labNew_PendingPreKey())
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag >>> 3) {
      case 1:
        m.preKeyId = r.uint32()
        m._preKeyId = 'preKeyId'
        break
      case 2:
        m.baseKey = r.bytes()
        m._baseKey = 'baseKey'
        break
      case 3:
        m.signedPreKeyId = r.uint32() | 0
        m._signedPreKeyId = 'signedPreKeyId'
        break
      case 4:
        m.kyberPreKeyId = r.uint32()
        m._kyberPreKeyId = 'kyberPreKeyId'
        break
      case 5:
        m.kyberCiphertext = r.bytes()
        m._kyberCiphertext = 'kyberCiphertext'
        break
      default:
        throw new Error('lab: tag ' + tag)
    }
  }
  return m
}
function encodePendingKeyExchange(m: TPendingKeyExchange, w: Writer): Writer {
  if (null != m.sequence && Object.prototype.hasOwnProperty.call(m, 'sequence')) w.uint32(8).uint32(m.sequence as number)
  if (null != m.localBaseKey && Object.prototype.hasOwnProperty.call(m, 'localBaseKey')) w.uint32(18).bytes(m.localBaseKey as Uint8Array)
  if (null != m.localBaseKeyPrivate && Object.prototype.hasOwnProperty.call(m, 'localBaseKeyPrivate')) w.uint32(26).bytes(m.localBaseKeyPrivate as Uint8Array)
  if (null != m.localRatchetKey && Object.prototype.hasOwnProperty.call(m, 'localRatchetKey')) w.uint32(34).bytes(m.localRatchetKey as Uint8Array)
  if (null != m.localRatchetKeyPrivate && Object.prototype.hasOwnProperty.call(m, 'localRatchetKeyPrivate')) w.uint32(42).bytes(m.localRatchetKeyPrivate as Uint8Array)
  if (null != m.localIdentityKey && Object.prototype.hasOwnProperty.call(m, 'localIdentityKey')) w.uint32(58).bytes(m.localIdentityKey as Uint8Array)
  if (null != m.localIdentityKeyPrivate && Object.prototype.hasOwnProperty.call(m, 'localIdentityKeyPrivate')) w.uint32(66).bytes(m.localIdentityKeyPrivate as Uint8Array)
  return w
}
function decodePendingKeyExchange(r: Reader, len: number): TPendingKeyExchange {
  const end = r.pos + len
  const m = viewPendingKeyExchange(holder.labNew_PendingKeyExchange())
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag >>> 3) {
      case 1:
        m.sequence = r.uint32()
        m._sequence = 'sequence'
        break
      case 2:
        m.localBaseKey = r.bytes()
        m._localBaseKey = 'localBaseKey'
        break
      case 3:
        m.localBaseKeyPrivate = r.bytes()
        m._localBaseKeyPrivate = 'localBaseKeyPrivate'
        break
      case 4:
        m.localRatchetKey = r.bytes()
        m._localRatchetKey = 'localRatchetKey'
        break
      case 5:
        m.localRatchetKeyPrivate = r.bytes()
        m._localRatchetKeyPrivate = 'localRatchetKeyPrivate'
        break
      case 7:
        m.localIdentityKey = r.bytes()
        m._localIdentityKey = 'localIdentityKey'
        break
      case 8:
        m.localIdentityKeyPrivate = r.bytes()
        m._localIdentityKeyPrivate = 'localIdentityKeyPrivate'
        break
      default:
        throw new Error('lab: tag ' + tag)
    }
  }
  return m
}
function encodeSession(m: TSession, w: Writer): Writer {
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
function decodeSession(r: Reader, len: number): TSession {
  const end = r.pos + len
  const m = viewSession(holder.labNew_Session())
  const chains: TChain[] = []
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag >>> 3) {
      case 1:
        m.sessionVersion = r.uint32()
        m._sessionVersion = 'sessionVersion'
        break
      case 2:
        m.localIdentityPublic = r.bytes()
        m._localIdentityPublic = 'localIdentityPublic'
        break
      case 3:
        m.remoteIdentityPublic = r.bytes()
        m._remoteIdentityPublic = 'remoteIdentityPublic'
        break
      case 4:
        m.rootKey = r.bytes()
        m._rootKey = 'rootKey'
        break
      case 5:
        m.previousCounter = r.uint32()
        m._previousCounter = 'previousCounter'
        break
      case 6:
        m.senderChain = decodeChain(r, r.uint32())
        m._senderChain = 'senderChain'
        break
      case 7:
        chains.push(decodeChain(r, r.uint32()))
        break
      case 8:
        m.pendingKeyExchange = decodePendingKeyExchange(r, r.uint32())
        m._pendingKeyExchange = 'pendingKeyExchange'
        break
      case 9:
        m.pendingPreKey = decodePendingPreKey(r, r.uint32())
        m._pendingPreKey = 'pendingPreKey'
        break
      case 10:
        m.remoteRegistrationId = r.uint32()
        m._remoteRegistrationId = 'remoteRegistrationId'
        break
      case 11:
        m.localRegistrationId = r.uint32()
        m._localRegistrationId = 'localRegistrationId'
        break
      case 12:
        m.needsRefresh = r.uint32() !== 0
        m._needsRefresh = 'needsRefresh'
        break
      case 13:
        m.aliceBaseKey = r.bytes()
        m._aliceBaseKey = 'aliceBaseKey'
        break
      default:
        throw new Error('lab: tag ' + tag)
    }
  }
  if (chains.length) m.receiverChains = chains
  return m
}
function encodeRec(m: TRec, w: Writer): Writer {
  if (null != m.currentSession && Object.prototype.hasOwnProperty.call(m, 'currentSession')) encodeSession(m.currentSession, w.uint32(10).fork()).ldelim()
  if (null != m.previousSessions && m.previousSessions.length) for (let i = 0; i < m.previousSessions.length; ++i) encodeSession(m.previousSessions[i], w.uint32(18).fork()).ldelim()
  return w
}
function decodeRec(r: Reader, len: number): TRec {
  const end = r.pos + len
  const m = viewRec(holder.labNew_Rec())
  const prev: TSession[] = []
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag >>> 3) {
      case 1:
        m.currentSession = decodeSession(r, r.uint32())
        m._currentSession = 'currentSession'
        break
      case 2:
        prev.push(decodeSession(r, r.uint32()))
        break
      default:
        throw new Error('lab: tag ' + tag)
    }
  }
  if (prev.length) m.previousSessions = prev
  return m
}
const write = (m: TRec): Uint8Array => encodeRec(m, new BufferWriter()).finish()
const read = (b: Uint8Array): any => decodeRec(new BufferReader(b), b.length)
export function labInstall(): void {
  if (holder !== null) return
  holder = proto.RecordStructure as any
  origEncode = holder.encode
  origDecode = holder.decode
holder.encode = (m: any): any => {
  nEnc += 1
  let out: Uint8Array
  try {
    out = write(viewRec(m))
  } catch {
    nFall += 1
    console.error(`LABCODEC FALLBACK ${nFall}`)
    out = refEncode(m)
  }
  if (CHECK) {
    let ref = refEncode(m)
    if (PLANT) ref = refEncode(plant(ref))
    same(out, ref, 'encode')
  }
  note()
  return { finish: (): Uint8Array => out }
}
holder.decode = (b: any): any => {
  nDec += 1
  const out = read(b as Uint8Array)
  if (CHECK) {
    const ref: any = PLANT ? plant(b as Uint8Array) : origDecode(b)
    same(refEncode(out), refEncode(ref), 'decode')
  }
  note()
  return out
}
  if (process.env.LABCODEC_BADTYPE === '1') {
    const bad: any = { currentSession: { sessionVersion: 3, previousCounter: '5', rootKey: Buffer.from([1, 2, 3]), receiverChains: [{ chainKey: { index: '7', key: Buffer.from([4]) } }] } }
    const bytes: Uint8Array = holder.encode(bad).finish()
    console.error(`LABPROBE ${Buffer.from(bytes).toString('hex')} fall=${nFall}`)
  }
}
