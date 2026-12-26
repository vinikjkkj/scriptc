// MB/s of Node's ciphers over 64 KiB messages, beside cipher.c.
import { createCipheriv, createDecipheriv, createHash, createHmac } from 'node:crypto'
const key = Buffer.alloc(32, 7), iv = Buffer.alloc(16, 1), giv = Buffer.alloc(12), data = Buffer.alloc(1 << 16, 3)
const g = createCipheriv('aes-256-gcm', key, giv)
const gct = Buffer.concat([g.update(data), g.final()]), gtag = g.getAuthTag()
const ops = {
  'cbc-decrypt': () => { const d = createDecipheriv('aes-256-cbc', key, iv); d.setAutoPadding(false); d.update(data) },
  'cbc-encrypt': () => { createCipheriv('aes-256-cbc', key, iv).update(data) },
  ctr: () => { createCipheriv('aes-256-ctr', key, iv).update(data) },
  'gcm-encrypt': () => { const c = createCipheriv('aes-256-gcm', key, giv); c.update(data); c.final(); c.getAuthTag() },
  'gcm-decrypt': () => { const d = createDecipheriv('aes-256-gcm', key, giv); d.setAuthTag(gtag); d.update(gct); d.final() },
  sha256: () => { createHash('sha256').update(data).digest() },
  'hmac-sha256': () => { createHmac('sha256', key).update(data).digest() },
}
for (const [name, f] of Object.entries(ops)) {
  let best = 0
  for (let rep = 0; rep < 3; rep++) {
    const t0 = performance.now()
    let t, bytes = 0
    do { for (let k = 0; k < 16; k++) { f(); bytes += data.length } t = performance.now() - t0 } while (t < 400)
    best = Math.max(best, bytes / t / 1000)
  }
  console.log(name.padEnd(12), best.toFixed(0).padStart(8), 'MB/s')
}
