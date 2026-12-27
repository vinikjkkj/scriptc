# gen.py <outdir>: the protobufjs writer/reader/message structure by hand, emitted twice with the ONLY difference being
# constructor functions + prototype assignment (es5.js) against class syntax (es6.js).
import sys
MSGS = [
  ('ChainKey', [(1,'index','u'), (2,'key','b')]),
  ('Chain', [(1,'senderRatchetKey','b'), (2,'senderRatchetKeyPrivate','b'), (3,'chainKey','m:ChainKey'), (4,'messageKeys','r:ChainKey')]),
  ('Session', [(1,'sessionVersion','u'), (2,'localIdentityPublic','b'), (3,'remoteIdentityPublic','b'), (4,'rootKey','b'), (5,'previousCounter','u'),
               (6,'senderChain','m:Chain'), (7,'receiverChains','r:Chain'), (10,'remoteRegistrationId','u'), (11,'localRegistrationId','u'), (13,'aliceBaseKey','b')]),
  ('Rec', [(1,'currentSession','m:Session'), (2,'previousSessions','r:Session')]),
]
# name -> (constructor params, constructor body, [(method, params, body)])
CLASSES = [
  ('Op', 'fn, len, val', 'this.fn = fn; this.len = len; this.next = void 0; this.val = val', []),
  ('State', 'w', 'this.head = w.head; this.tail = w.tail; this.len = w.len; this.next = w.states', []),
  ('Writer', '', 'this.len = 0; this.head = new Op(noop, 0, 0); this.tail = this.head; this.states = null', [
    ('_push', 'fn, len, val', 'this.tail = this.tail.next = new Op(fn, len, val); this.len += len; return this'),
    ('uint32', 'v', 'this.len += (this.tail = this.tail.next = new Op(writeVarint, (v >>>= 0) < 128 ? 1 : v < 16384 ? 2 : v < 2097152 ? 3 : v < 268435456 ? 4 : 5, v)).len; return this'),
    ('bytes', 'b', 'var len = b.length >>> 0; if (!len) return this._push(writeByte, 1, 0); return this.uint32(len)._push(writeBytes, len, b)'),
    ('fork', '', 'this.states = new State(this); this.head = this.tail = new Op(noop, 0, 0); this.len = 0; return this'),
    ('reset', '', 'if (this.states) { this.head = this.states.head; this.tail = this.states.tail; this.len = this.states.len; this.states = this.states.next } else { this.head = this.tail = new Op(noop, 0, 0); this.len = 0 } return this'),
    ('ldelim', '', 'var head = this.head, tail = this.tail, len = this.len; this.reset().uint32(len); if (len) { this.tail.next = head.next; this.tail = tail; this.len += len } return this'),
    ('finish', '', 'var head = this.head.next, buf = new Uint8Array(this.len), pos = 0; while (head) { head.fn(head.val, buf, pos); pos += head.len; head = head.next } return buf'),
  ]),
  ('Reader', 'buf', 'this.buf = buf; this.pos = 0; this.len = buf.length', [
    ('uint32', '', 'var b = this.buf, p = this.pos, v = (b[p] & 127) >>> 0; if (b[p++] < 128) { this.pos = p; return v } var s = 7; for (;;) { v = (v | (b[p] & 127) << s) >>> 0; if (b[p++] < 128) { this.pos = p; return v } s += 7 }'),
    ('bytes', '', 'var n = this.uint32(), s = this.pos; this.pos = s + n; return this.buf.subarray(s, s + n)'),
  ]),
]
def emit(es6, oneof):
  o = ['"use strict";', 'function noop() {}',
       'function writeByte(v, buf, pos) { buf[pos] = v & 255 }',
       'function writeVarint(v, buf, pos) { while (v > 127) { buf[pos++] = v & 127 | 128; v >>>= 7 } buf[pos] = v }',
       'function writeBytes(v, buf, pos) { buf.set(v, pos) }',
       'var emptyArray = Object.freeze([])',
       'function oneOfGetter(names) { var m = {}; for (var i = 0; i < names.length; ++i) m[names[i]] = 1; return function () { for (var k = Object.keys(this), i = k.length - 1; i > -1; --i) if (1 === m[k[i]] && void 0 !== this[k[i]] && null !== this[k[i]]) return k[i] } }',
       'function oneOfSetter(names) { return function (name) { for (var i = 0; i < names.length; ++i) names[i] !== name && delete this[names[i]] } }',
       'var names', 'var empty = new Uint8Array(0)']
  def decl(name, params, body, methods):
    if oneof == 'typed':
      body = body.replace('this.len = len', 'this.len = len | 0').replace('this.len = buf.length', 'this.len = buf.length | 0').replace('this.len = w.len', 'this.len = w.len | 0')
    if es6:
      o.append('class %s {' % name); o.append('  constructor(%s) { %s }' % (params, body))
      for m, p, b in methods: o.append('  %s(%s) { %s }' % (m, p, b))
      o.append('}')
    else:
      o.append('function %s(%s) { %s }' % (name, params, body))
      for m, p, b in methods: o.append('%s.prototype.%s = function (%s) { %s }' % (name, m, p, b))
  for c in CLASSES: decl(*c)
  for name, fields in MSGS:
    body = '; '.join('this.%s = []' % f for _, f, t in fields if t.startswith('r:'))
    if oneof in ('ctor', 'typed'):
      init = {'u': '-1' if oneof == 'typed' else 'null', 'b': 'empty' if oneof == 'typed' else 'null'}
      body = '; '.join('this.%s = %s' % (f, '[]' if t.startswith('r:') else init.get(t, 'null')) for _, f, t in fields)
    if oneof == 'accessor':
      o.append('var names_%s = {}' % name)
      o.append('class %s {' % name); o.append('  constructor() { %s }' % body)
      for _, f, t in fields:
        if not t.startswith('r:'):
          o.append('  get _%s() { return names_%s.g_%s.call(this) }' % (f, name, f))
          o.append('  set _%s(v) { names_%s.s_%s.call(this, v) }' % (f, name, f))
      o.append('}')
      for _, f, t in fields:
        if not t.startswith('r:'):
          o.append('names_%s.g_%s = oneOfGetter(names = ["%s"]); names_%s.s_%s = oneOfSetter(names)' % (name, f, f, name, f))
    else:
      decl(name, '', body, [])
    for _, f, t in (fields if oneof not in ('ctor', 'typed') else []):
      o.append('%s.prototype.%s = %s' % (name, f, 'emptyArray' if t.startswith('r:') else 'null'))
      if not t.startswith('r:') and oneof == 'define':
        o.append('Object.defineProperty(%s.prototype, "_%s", { get: oneOfGetter(names = ["%s"]), set: oneOfSetter(names) })' % (name, f, f))
    e = ['function encode%s(m, w) {' % name]
    for n, f, t in fields:
      has = 'null != m.%s && Object.hasOwnProperty.call(m, "%s")' % (f, f)
      if oneof == 'ctor': has = 'null != m.%s' % f
      if oneof == 'typed': has = 'm.%s >= 0' % f if t == 'u' else 'm.%s.length' % f if t == 'b' else 'null !== m.%s' % f
      if t == 'u': e.append('  if (%s) w.uint32(%d).uint32(m.%s)' % (has, n * 8, f))
      elif t == 'b': e.append('  if (%s) w.uint32(%d).bytes(m.%s)' % (has, n * 8 + 2, f))
      elif t.startswith('m:'): e.append('  if (%s) encode%s(m.%s, w.uint32(%d).fork()).ldelim()' % (has, t[2:], f, n * 8 + 2))
      else: e.append('  if (null != m.%s && m.%s.length) for (var i = 0; i < m.%s.length; ++i) encode%s(m.%s[i], w.uint32(%d).fork()).ldelim()' % (f, f, f, t[2:], f, n * 8 + 2))
    e.append('  return w'); e.append('}'); o.extend(e)
    d = ['function decode%s(r, len) {' % name, '  var end = r.pos + len, m = new %s()' % name, '  while (r.pos < end) {', '    var tag = r.uint32()', '    switch (tag >>> 3) {']
    for n, f, t in fields:
      one = '' if oneof in ('none', 'ctor', 'typed') else ', m._%s = "%s"' % (f, f)
      if t == 'u': d.append('      case %d: m.%s = r.uint32()%s; break' % (n, f, one))
      elif t == 'b': d.append('      case %d: m.%s = r.bytes()%s; break' % (n, f, one))
      elif t.startswith('m:'): d.append('      case %d: m.%s = decode%s(r, r.uint32())%s; break' % (n, f, t[2:], one))
      else: d.append('      case %d: m.%s && m.%s.length || (m.%s = []); m.%s.push(decode%s(r, r.uint32())); break' % (n, f, f, f, f, t[2:]))
    d += ['      default: throw new Error("tag " + tag)', '    }', '  }', '  return m', '}']
    o.extend(d)
  for name, _f in MSGS: o.append('exports.new%s = function () { return new %s() }' % (name, name))
  o.append('exports.decode = function (b) { return decodeRec(new Reader(b), b.length) }')
  o.append('exports.encode = function (m) { return encodeRec(m, new Writer()).finish() }')
  return '\n'.join(o) + '\n'
for es6, oneof, n in ((False, 'define', 'es5'), (True, 'define', 'es6'), (False, 'none', 'es5n'), (True, 'none', 'es6n'), (True, 'accessor', 'es6a'), (True, 'ctor', 'es6c'), (True, 'typed', 'es6t')):
  open('%s/%s.js' % (sys.argv[1], n), 'w').write(emit(es6, oneof))
  open('%s/%s.d.ts' % (sys.argv[1], n), 'w').write('export declare function decode(b: Uint8Array): object\nexport declare function encode(m: object): Uint8Array\nexport declare function newChainKey(): any\nexport declare function newChain(): any\nexport declare function newSession(): any\nexport declare function newRec(): any\n')
