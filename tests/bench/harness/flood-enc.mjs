// flood-enc.mjs <fake-server dir> (LAB, agentreq): count what the fake peers encrypt, by type (pkmsg opens a session)
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const p = join(process.argv[2], 'src/api/FakePeer.ts')
const s = readFileSync(p, 'utf8')
const from = '        const { type, ciphertext } = await this.ratchet.encrypt(plaintext)\n        const finalCiphertext'
if (!s.includes('// labEnc')) {
  if (s.split(from).length !== 2) { console.error('flood-enc: pattern'); process.exit(6) }
  writeFileSync(p, s.replace(from, () => "        const { type, ciphertext } = await this.ratchet.encrypt(plaintext)\n        { const c = ((globalThis as any).__labEnc ??= {}); c['recv_' + type] = (c['recv_' + type] ?? 0) + 1 } // labEnc\n        const finalCiphertext"))
}
console.log('flood-enc: applied')
