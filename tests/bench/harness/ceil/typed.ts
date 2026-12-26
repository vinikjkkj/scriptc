import { PAYLOAD, N, report } from './common'
// Hand-written codec for the same two messages: declared fields, a reader over the bytes, a writer with the same length-delimited framing.
class Reader {
  pos = 0
  buf: Uint8Array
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
}
class Writer {
  buf = new Uint8Array(1024)
  len = 0
  u32(v: number): void {
    while (v > 127) {
      this.buf[this.len++] = (v & 127) | 128
      v >>>= 7
    }
    this.buf[this.len++] = v
  }
  bytes(tag: number, b: Uint8Array): void {
    this.u32(tag)
    this.u32(b.length)
    this.buf.set(b, this.len)
    this.len += b.length
  }
  num(tag: number, v: number): void {
    this.u32(tag)
    this.u32(v)
  }
  begin(tag: number): number {
    this.u32(tag)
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
    return this.buf.slice(0, this.len)
  }
}
class ChainKey {
  index: number | null = null
  key: Uint8Array | null = null
}
class Chain {
  senderRatchetKey: Uint8Array | null = null
  senderRatchetKeyPrivate: Uint8Array | null = null
  chainKey: ChainKey | null = null
  messageKeys: ChainKey[] = []
}
class Session {
  sessionVersion: number | null = null
  localIdentityPublic: Uint8Array | null = null
  remoteIdentityPublic: Uint8Array | null = null
  rootKey: Uint8Array | null = null
  previousCounter: number | null = null
  senderChain: Chain | null = null
  receiverChains: Chain[] = []
  remoteRegistrationId: number | null = null
  localRegistrationId: number | null = null
  aliceBaseKey: Uint8Array | null = null
}
class Rec {
  currentSession: Session | null = null
}
function readChainKey(r: Reader, end: number): ChainKey {
  const m = new ChainKey()
  while (r.pos < end) {
    const t = r.u32()
    if (t === 8) m.index = r.u32()
    else if (t === 18) m.key = r.bytes()
    else throw new Error('tag')
  }
  return m
}
function readChain(r: Reader, end: number): Chain {
  const m = new Chain()
  while (r.pos < end) {
    const t = r.u32()
    if (t === 10) m.senderRatchetKey = r.bytes()
    else if (t === 18) m.senderRatchetKeyPrivate = r.bytes()
    else if (t === 26) {
      const n = r.u32()
      m.chainKey = readChainKey(r, r.pos + n)
    } else throw new Error('tag')
  }
  return m
}
function readSession(r: Reader, end: number): Session {
  const m = new Session()
  while (r.pos < end) {
    const t = r.u32()
    if (t === 8) m.sessionVersion = r.u32()
    else if (t === 18) m.localIdentityPublic = r.bytes()
    else if (t === 26) m.remoteIdentityPublic = r.bytes()
    else if (t === 34) m.rootKey = r.bytes()
    else if (t === 40) m.previousCounter = r.u32()
    else if (t === 50) {
      const n = r.u32()
      m.senderChain = readChain(r, r.pos + n)
    } else if (t === 58) {
      const n = r.u32()
      m.receiverChains.push(readChain(r, r.pos + n))
    } else if (t === 80) m.remoteRegistrationId = r.u32()
    else if (t === 88) m.localRegistrationId = r.u32()
    else if (t === 106) m.aliceBaseKey = r.bytes()
    else throw new Error('tag ' + t)
  }
  return m
}
function decode(b: Uint8Array): Rec {
  const r = new Reader(b)
  const m = new Rec()
  while (r.pos < b.length) {
    const t = r.u32()
    if (t !== 10) throw new Error('tag')
    const n = r.u32()
    m.currentSession = readSession(r, r.pos + n)
  }
  return m
}
function writeChain(w: Writer, m: Chain): void {
  if (m.senderRatchetKey !== null) w.bytes(10, m.senderRatchetKey)
  if (m.senderRatchetKeyPrivate !== null) w.bytes(18, m.senderRatchetKeyPrivate)
  const k = m.chainKey
  if (k !== null) {
    const s = w.begin(26)
    if (k.index !== null) w.num(8, k.index)
    if (k.key !== null) w.bytes(18, k.key)
    w.end(s)
  }
}
function encode(rec: Rec): Uint8Array {
  const w = new Writer()
  const m = rec.currentSession
  if (m !== null) {
    const s = w.begin(10)
    if (m.sessionVersion !== null) w.num(8, m.sessionVersion)
    if (m.localIdentityPublic !== null) w.bytes(18, m.localIdentityPublic)
    if (m.remoteIdentityPublic !== null) w.bytes(26, m.remoteIdentityPublic)
    if (m.rootKey !== null) w.bytes(34, m.rootKey)
    if (m.previousCounter !== null) w.num(40, m.previousCounter)
    if (m.senderChain !== null) {
      const c = w.begin(50)
      writeChain(w, m.senderChain)
      w.end(c)
    }
    for (const rc of m.receiverChains) {
      const c = w.begin(58)
      writeChain(w, rc)
      w.end(c)
    }
    if (m.remoteRegistrationId !== null) w.num(80, m.remoteRegistrationId)
    if (m.localRegistrationId !== null) w.num(88, m.localRegistrationId)
    if (m.aliceBaseKey !== null) w.bytes(106, m.aliceBaseKey)
    w.end(s)
  }
  return w.finish()
}
let sum = 0
let last: Uint8Array = PAYLOAD
let t0 = performance.now()
for (let i = 0; i < N; i++) {
  last = encode(decode(PAYLOAD))
  sum += last.length
}
report('typed-both', t0, sum, last)

sum = 0
t0 = performance.now()
for (let i = 0; i < N; i++) sum += decode(PAYLOAD).currentSession === null ? 0 : 1
report('typed-decode', t0, sum, last)
