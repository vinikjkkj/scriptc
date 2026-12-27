// lab/dynmysql: preload for the Node lane of cyc.mjs: counts node:crypto primitives and prints the running totals before every bench phase mark.
const crypto = require('node:crypto')
const util = require('node:util')
const { syncBuiltinESMExports } = require('node:module')
const count = {}
const KIND = { diffieHellman: 'dh', generateKeyPair: 'keygen', generateKeyPairSync: 'keygen', sign: 'sign', verify: 'verify', createHash: 'digest', createHmac: 'hmac', hkdfSync: 'hmac', hkdf: 'hmac', createCipheriv: 'cipher', createDecipheriv: 'cipher', pbkdf2: 'pbkdf2', pbkdf2Sync: 'pbkdf2', randomBytes: 'random' }
for (const [name, kind] of Object.entries(KIND)) {
  const real = crypto[name]
  if (typeof real !== 'function') continue
  const counted = (fn) => function (...args) { count[kind] = (count[kind] ?? 0) + 1; return fn.apply(this, args) }
  const wrapped = counted(real)
  // generateKeyPair resolves to { publicKey, privateKey } through an internal symbol on the function: keep every one
  for (const s of Object.getOwnPropertySymbols(real)) wrapped[s] = real[s]
  if (real[util.promisify.custom]) wrapped[util.promisify.custom] = counted(real[util.promisify.custom])
  crypto[name] = wrapped
}
syncBuiltinESMExports()
const write = process.stdout.write.bind(process.stdout)
process.stdout.write = (chunk, ...rest) => {
  if (typeof chunk === 'string' && chunk.startsWith('[phase-')) write(`CRY ${JSON.stringify(count)}\n`)
  return write(chunk, ...rest)
}
