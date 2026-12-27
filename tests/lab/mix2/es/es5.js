"use strict";
function noop() {}
function writeByte(v, buf, pos) { buf[pos] = v & 255 }
function writeVarint(v, buf, pos) { while (v > 127) { buf[pos++] = v & 127 | 128; v >>>= 7 } buf[pos] = v }
function writeBytes(v, buf, pos) { buf.set(v, pos) }
var emptyArray = Object.freeze([])
function oneOfGetter(names) { var m = {}; for (var i = 0; i < names.length; ++i) m[names[i]] = 1; return function () { for (var k = Object.keys(this), i = k.length - 1; i > -1; --i) if (1 === m[k[i]] && void 0 !== this[k[i]] && null !== this[k[i]]) return k[i] } }
function oneOfSetter(names) { return function (name) { for (var i = 0; i < names.length; ++i) names[i] !== name && delete this[names[i]] } }
var names
var empty = new Uint8Array(0)
function Op(fn, len, val) { this.fn = fn; this.len = len; this.next = void 0; this.val = val }
function State(w) { this.head = w.head; this.tail = w.tail; this.len = w.len; this.next = w.states }
function Writer() { this.len = 0; this.head = new Op(noop, 0, 0); this.tail = this.head; this.states = null }
Writer.prototype._push = function (fn, len, val) { this.tail = this.tail.next = new Op(fn, len, val); this.len += len; return this }
Writer.prototype.uint32 = function (v) { this.len += (this.tail = this.tail.next = new Op(writeVarint, (v >>>= 0) < 128 ? 1 : v < 16384 ? 2 : v < 2097152 ? 3 : v < 268435456 ? 4 : 5, v)).len; return this }
Writer.prototype.bytes = function (b) { var len = b.length >>> 0; if (!len) return this._push(writeByte, 1, 0); return this.uint32(len)._push(writeBytes, len, b) }
Writer.prototype.fork = function () { this.states = new State(this); this.head = this.tail = new Op(noop, 0, 0); this.len = 0; return this }
Writer.prototype.reset = function () { if (this.states) { this.head = this.states.head; this.tail = this.states.tail; this.len = this.states.len; this.states = this.states.next } else { this.head = this.tail = new Op(noop, 0, 0); this.len = 0 } return this }
Writer.prototype.ldelim = function () { var head = this.head, tail = this.tail, len = this.len; this.reset().uint32(len); if (len) { this.tail.next = head.next; this.tail = tail; this.len += len } return this }
Writer.prototype.finish = function () { var head = this.head.next, buf = new Uint8Array(this.len), pos = 0; while (head) { head.fn(head.val, buf, pos); pos += head.len; head = head.next } return buf }
function Reader(buf) { this.buf = buf; this.pos = 0; this.len = buf.length }
Reader.prototype.uint32 = function () { var b = this.buf, p = this.pos, v = (b[p] & 127) >>> 0; if (b[p++] < 128) { this.pos = p; return v } var s = 7; for (;;) { v = (v | (b[p] & 127) << s) >>> 0; if (b[p++] < 128) { this.pos = p; return v } s += 7 } }
Reader.prototype.bytes = function () { var n = this.uint32(), s = this.pos; this.pos = s + n; return this.buf.subarray(s, s + n) }
function ChainKey() {  }
ChainKey.prototype.index = null
Object.defineProperty(ChainKey.prototype, "_index", { get: oneOfGetter(names = ["index"]), set: oneOfSetter(names) })
ChainKey.prototype.key = null
Object.defineProperty(ChainKey.prototype, "_key", { get: oneOfGetter(names = ["key"]), set: oneOfSetter(names) })
function encodeChainKey(m, w) {
  if (null != m.index && Object.hasOwnProperty.call(m, "index")) w.uint32(8).uint32(m.index)
  if (null != m.key && Object.hasOwnProperty.call(m, "key")) w.uint32(18).bytes(m.key)
  return w
}
function decodeChainKey(r, len) {
  var end = r.pos + len, m = new ChainKey()
  while (r.pos < end) {
    var tag = r.uint32()
    switch (tag >>> 3) {
      case 1: m.index = r.uint32(), m._index = "index"; break
      case 2: m.key = r.bytes(), m._key = "key"; break
      default: throw new Error("tag " + tag)
    }
  }
  return m
}
function Chain() { this.messageKeys = [] }
Chain.prototype.senderRatchetKey = null
Object.defineProperty(Chain.prototype, "_senderRatchetKey", { get: oneOfGetter(names = ["senderRatchetKey"]), set: oneOfSetter(names) })
Chain.prototype.senderRatchetKeyPrivate = null
Object.defineProperty(Chain.prototype, "_senderRatchetKeyPrivate", { get: oneOfGetter(names = ["senderRatchetKeyPrivate"]), set: oneOfSetter(names) })
Chain.prototype.chainKey = null
Object.defineProperty(Chain.prototype, "_chainKey", { get: oneOfGetter(names = ["chainKey"]), set: oneOfSetter(names) })
Chain.prototype.messageKeys = emptyArray
function encodeChain(m, w) {
  if (null != m.senderRatchetKey && Object.hasOwnProperty.call(m, "senderRatchetKey")) w.uint32(10).bytes(m.senderRatchetKey)
  if (null != m.senderRatchetKeyPrivate && Object.hasOwnProperty.call(m, "senderRatchetKeyPrivate")) w.uint32(18).bytes(m.senderRatchetKeyPrivate)
  if (null != m.chainKey && Object.hasOwnProperty.call(m, "chainKey")) encodeChainKey(m.chainKey, w.uint32(26).fork()).ldelim()
  if (null != m.messageKeys && m.messageKeys.length) for (var i = 0; i < m.messageKeys.length; ++i) encodeChainKey(m.messageKeys[i], w.uint32(34).fork()).ldelim()
  return w
}
function decodeChain(r, len) {
  var end = r.pos + len, m = new Chain()
  while (r.pos < end) {
    var tag = r.uint32()
    switch (tag >>> 3) {
      case 1: m.senderRatchetKey = r.bytes(), m._senderRatchetKey = "senderRatchetKey"; break
      case 2: m.senderRatchetKeyPrivate = r.bytes(), m._senderRatchetKeyPrivate = "senderRatchetKeyPrivate"; break
      case 3: m.chainKey = decodeChainKey(r, r.uint32()), m._chainKey = "chainKey"; break
      case 4: m.messageKeys && m.messageKeys.length || (m.messageKeys = []); m.messageKeys.push(decodeChainKey(r, r.uint32())); break
      default: throw new Error("tag " + tag)
    }
  }
  return m
}
function Session() { this.receiverChains = [] }
Session.prototype.sessionVersion = null
Object.defineProperty(Session.prototype, "_sessionVersion", { get: oneOfGetter(names = ["sessionVersion"]), set: oneOfSetter(names) })
Session.prototype.localIdentityPublic = null
Object.defineProperty(Session.prototype, "_localIdentityPublic", { get: oneOfGetter(names = ["localIdentityPublic"]), set: oneOfSetter(names) })
Session.prototype.remoteIdentityPublic = null
Object.defineProperty(Session.prototype, "_remoteIdentityPublic", { get: oneOfGetter(names = ["remoteIdentityPublic"]), set: oneOfSetter(names) })
Session.prototype.rootKey = null
Object.defineProperty(Session.prototype, "_rootKey", { get: oneOfGetter(names = ["rootKey"]), set: oneOfSetter(names) })
Session.prototype.previousCounter = null
Object.defineProperty(Session.prototype, "_previousCounter", { get: oneOfGetter(names = ["previousCounter"]), set: oneOfSetter(names) })
Session.prototype.senderChain = null
Object.defineProperty(Session.prototype, "_senderChain", { get: oneOfGetter(names = ["senderChain"]), set: oneOfSetter(names) })
Session.prototype.receiverChains = emptyArray
Session.prototype.remoteRegistrationId = null
Object.defineProperty(Session.prototype, "_remoteRegistrationId", { get: oneOfGetter(names = ["remoteRegistrationId"]), set: oneOfSetter(names) })
Session.prototype.localRegistrationId = null
Object.defineProperty(Session.prototype, "_localRegistrationId", { get: oneOfGetter(names = ["localRegistrationId"]), set: oneOfSetter(names) })
Session.prototype.aliceBaseKey = null
Object.defineProperty(Session.prototype, "_aliceBaseKey", { get: oneOfGetter(names = ["aliceBaseKey"]), set: oneOfSetter(names) })
function encodeSession(m, w) {
  if (null != m.sessionVersion && Object.hasOwnProperty.call(m, "sessionVersion")) w.uint32(8).uint32(m.sessionVersion)
  if (null != m.localIdentityPublic && Object.hasOwnProperty.call(m, "localIdentityPublic")) w.uint32(18).bytes(m.localIdentityPublic)
  if (null != m.remoteIdentityPublic && Object.hasOwnProperty.call(m, "remoteIdentityPublic")) w.uint32(26).bytes(m.remoteIdentityPublic)
  if (null != m.rootKey && Object.hasOwnProperty.call(m, "rootKey")) w.uint32(34).bytes(m.rootKey)
  if (null != m.previousCounter && Object.hasOwnProperty.call(m, "previousCounter")) w.uint32(40).uint32(m.previousCounter)
  if (null != m.senderChain && Object.hasOwnProperty.call(m, "senderChain")) encodeChain(m.senderChain, w.uint32(50).fork()).ldelim()
  if (null != m.receiverChains && m.receiverChains.length) for (var i = 0; i < m.receiverChains.length; ++i) encodeChain(m.receiverChains[i], w.uint32(58).fork()).ldelim()
  if (null != m.remoteRegistrationId && Object.hasOwnProperty.call(m, "remoteRegistrationId")) w.uint32(80).uint32(m.remoteRegistrationId)
  if (null != m.localRegistrationId && Object.hasOwnProperty.call(m, "localRegistrationId")) w.uint32(88).uint32(m.localRegistrationId)
  if (null != m.aliceBaseKey && Object.hasOwnProperty.call(m, "aliceBaseKey")) w.uint32(106).bytes(m.aliceBaseKey)
  return w
}
function decodeSession(r, len) {
  var end = r.pos + len, m = new Session()
  while (r.pos < end) {
    var tag = r.uint32()
    switch (tag >>> 3) {
      case 1: m.sessionVersion = r.uint32(), m._sessionVersion = "sessionVersion"; break
      case 2: m.localIdentityPublic = r.bytes(), m._localIdentityPublic = "localIdentityPublic"; break
      case 3: m.remoteIdentityPublic = r.bytes(), m._remoteIdentityPublic = "remoteIdentityPublic"; break
      case 4: m.rootKey = r.bytes(), m._rootKey = "rootKey"; break
      case 5: m.previousCounter = r.uint32(), m._previousCounter = "previousCounter"; break
      case 6: m.senderChain = decodeChain(r, r.uint32()), m._senderChain = "senderChain"; break
      case 7: m.receiverChains && m.receiverChains.length || (m.receiverChains = []); m.receiverChains.push(decodeChain(r, r.uint32())); break
      case 10: m.remoteRegistrationId = r.uint32(), m._remoteRegistrationId = "remoteRegistrationId"; break
      case 11: m.localRegistrationId = r.uint32(), m._localRegistrationId = "localRegistrationId"; break
      case 13: m.aliceBaseKey = r.bytes(), m._aliceBaseKey = "aliceBaseKey"; break
      default: throw new Error("tag " + tag)
    }
  }
  return m
}
function Rec() { this.previousSessions = [] }
Rec.prototype.currentSession = null
Object.defineProperty(Rec.prototype, "_currentSession", { get: oneOfGetter(names = ["currentSession"]), set: oneOfSetter(names) })
Rec.prototype.previousSessions = emptyArray
function encodeRec(m, w) {
  if (null != m.currentSession && Object.hasOwnProperty.call(m, "currentSession")) encodeSession(m.currentSession, w.uint32(10).fork()).ldelim()
  if (null != m.previousSessions && m.previousSessions.length) for (var i = 0; i < m.previousSessions.length; ++i) encodeSession(m.previousSessions[i], w.uint32(18).fork()).ldelim()
  return w
}
function decodeRec(r, len) {
  var end = r.pos + len, m = new Rec()
  while (r.pos < end) {
    var tag = r.uint32()
    switch (tag >>> 3) {
      case 1: m.currentSession = decodeSession(r, r.uint32()), m._currentSession = "currentSession"; break
      case 2: m.previousSessions && m.previousSessions.length || (m.previousSessions = []); m.previousSessions.push(decodeSession(r, r.uint32())); break
      default: throw new Error("tag " + tag)
    }
  }
  return m
}
exports.newChainKey = function () { return new ChainKey() }
exports.newChain = function () { return new Chain() }
exports.newSession = function () { return new Session() }
exports.newRec = function () { return new Rec() }
exports.decode = function (b) { return decodeRec(new Reader(b), b.length) }
exports.encode = function (m) { return encodeRec(m, new Writer()).finish() }
