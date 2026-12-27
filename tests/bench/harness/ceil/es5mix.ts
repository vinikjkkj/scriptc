import { newRec, newSession, newChain, newChainKey } from './es/es5'
import { PAYLOAD, N, report } from './common'
// Upper bound of typing only what a whole-program proof could reach: Reader and Writer (and Op, State) are typed classes with direct calls;
// the message objects are the same untyped ones es5.js builds (prototype defaults and oneof accessors), so every field stays dynamic.
class Reader {
  buf: Uint8Array
  pos = 0
  len: number
  constructor(buf: Uint8Array) {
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
const none = new Uint8Array(0)
class Op {
  next: Op | null = null
  constructor(public kind: number, public len: number, public num: number, public data: Uint8Array) {}
}
class State {
  constructor(public head: Op, public tail: Op, public len: number, public next: State | null) {}
}
class Writer {
  len = 0
  head: Op = new Op(0, 0, 0, none)
  tail: Op
  states: State | null = null
  constructor() {
    this.tail = this.head
  }
  push(kind: number, len: number, num: number, data: Uint8Array): Writer {
    const op = new Op(kind, len, num, data)
    this.tail.next = op
    this.tail = op
    this.len += len
    return this
  }
  uint32(v: number): Writer {
    v >>>= 0
    return this.push(1, v < 128 ? 1 : v < 16384 ? 2 : v < 2097152 ? 3 : v < 268435456 ? 4 : 5, v, none)
  }
  bytes(b: Uint8Array): Writer {
    const n = b.length >>> 0
    if (!n) return this.push(3, 1, 0, none)
    return this.uint32(n).push(2, n, 0, b)
  }
  fork(): Writer {
    this.states = new State(this.head, this.tail, this.len, this.states)
    this.head = this.tail = new Op(0, 0, 0, none)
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
      this.head = this.tail = new Op(0, 0, 0, none)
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
    const buf = new Uint8Array(this.len)
    let pos = 0
    while (op !== null) {
      if (op.kind === 1) {
        let v = op.num
        let p = pos
        while (v > 127) {
          buf[p++] = (v & 127) | 128
          v >>>= 7
        }
        buf[p] = v
      } else if (op.kind === 2) buf.set(op.data, pos)
      else if (op.kind === 3) buf[pos] = 0
      pos += op.len
      op = op.next
    }
    return buf
  }
}
function encodeChainKey(m: any, w: Writer): Writer {
  if (null != m.index && Object.prototype.hasOwnProperty.call(m, 'index')) w.uint32(8).uint32(m.index as number)
  if (null != m.key && Object.prototype.hasOwnProperty.call(m, 'key')) w.uint32(18).bytes(m.key as Uint8Array)
  return w
}
function decodeChainKey(r: Reader, len: number): any {
  const end = r.pos + len
  const m: any = newChainKey()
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
        throw new Error('tag ' + tag)
    }
  }
  return m
}
function encodeChain(m: any, w: Writer): Writer {
  if (null != m.senderRatchetKey && Object.prototype.hasOwnProperty.call(m, 'senderRatchetKey')) w.uint32(10).bytes(m.senderRatchetKey as Uint8Array)
  if (null != m.senderRatchetKeyPrivate && Object.prototype.hasOwnProperty.call(m, 'senderRatchetKeyPrivate')) w.uint32(18).bytes(m.senderRatchetKeyPrivate as Uint8Array)
  if (null != m.chainKey && Object.prototype.hasOwnProperty.call(m, 'chainKey')) encodeChainKey(m.chainKey, w.uint32(26).fork()).ldelim()
  if (null != m.messageKeys && m.messageKeys.length) for (let i = 0; i < m.messageKeys.length; ++i) encodeChainKey(m.messageKeys[i], w.uint32(34).fork()).ldelim()
  return w
}
function decodeChain(r: Reader, len: number): any {
  const end = r.pos + len
  const m: any = newChain()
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
        if (!(m.messageKeys && m.messageKeys.length)) m.messageKeys = []
        m.messageKeys.push(decodeChainKey(r, r.uint32()))
        break
      default:
        throw new Error('tag ' + tag)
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
  if (null != m.remoteRegistrationId && Object.prototype.hasOwnProperty.call(m, 'remoteRegistrationId')) w.uint32(80).uint32(m.remoteRegistrationId as number)
  if (null != m.localRegistrationId && Object.prototype.hasOwnProperty.call(m, 'localRegistrationId')) w.uint32(88).uint32(m.localRegistrationId as number)
  if (null != m.aliceBaseKey && Object.prototype.hasOwnProperty.call(m, 'aliceBaseKey')) w.uint32(106).bytes(m.aliceBaseKey as Uint8Array)
  return w
}
function decodeSession(r: Reader, len: number): any {
  const end = r.pos + len
  const m: any = newSession()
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
        if (!(m.receiverChains && m.receiverChains.length)) m.receiverChains = []
        m.receiverChains.push(decodeChain(r, r.uint32()))
        break
      case 10:
        m.remoteRegistrationId = r.uint32()
        m._remoteRegistrationId = 'remoteRegistrationId'
        break
      case 11:
        m.localRegistrationId = r.uint32()
        m._localRegistrationId = 'localRegistrationId'
        break
      case 13:
        m.aliceBaseKey = r.bytes()
        m._aliceBaseKey = 'aliceBaseKey'
        break
      default:
        throw new Error('tag ' + tag)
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
  const m: any = newRec()
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag >>> 3) {
      case 1:
        m.currentSession = decodeSession(r, r.uint32())
        m._currentSession = 'currentSession'
        break
      case 2:
        if (!(m.previousSessions && m.previousSessions.length)) m.previousSessions = []
        m.previousSessions.push(decodeSession(r, r.uint32()))
        break
      default:
        throw new Error('tag ' + tag)
    }
  }
  return m
}
const decode = (b: Uint8Array): any => decodeRec(new Reader(b), b.length)
const encode = (m: any): Uint8Array => encodeRec(m, new Writer()).finish()
let sum = 0
let last: Uint8Array = PAYLOAD
let t0 = performance.now()
for (let i = 0; i < N; i++) {
  last = encode(decode(PAYLOAD))
  sum += last.length
}
report('mix-both', t0, sum, last)
let keep: any = null
t0 = performance.now()
for (let i = 0; i < N; i++) keep = decode(PAYLOAD)
report('mix-decode', t0, sum, last)
