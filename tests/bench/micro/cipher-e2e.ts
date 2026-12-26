// MB/s of whole messages through createCipheriv / update / final, run compiled and on Node.
import { createCipheriv, createDecipheriv } from "node:crypto";

const key = Buffer.alloc(32, 7);
const iv = Buffer.alloc(16, 1);
const giv = Buffer.alloc(12, 2);

function rate(size: number, f: () => number): string {
  let best = 0;
  let sink = 0;
  for (let rep = 0; rep < 3; rep++) {
    const t0 = Date.now();
    let t = 0;
    let bytes = 0;
    do {
      for (let k = 0; k < 16; k++) {
        sink += f();
        bytes += size;
      }
      t = Date.now() - t0;
    } while (t < 300);
    best = Math.max(best, bytes / t / 1000);
  }
  return sink > 0 ? best.toFixed(1) : "!";
}

for (const size of [64, 1024, 65536, 1048576]) {
  const data = Buffer.alloc(size, 3);
  const e = createCipheriv("aes-256-cbc", key, iv);
  const cbc = Buffer.concat([e.update(data), e.final()]);
  const g = createCipheriv("aes-256-gcm", key, giv);
  const gct = Buffer.concat([g.update(data), g.final()]);
  const tag = g.getAuthTag();
  const cbcEnc = rate(size, () => {
    const c = createCipheriv("aes-256-cbc", key, iv);
    return c.update(data).length + c.final().length;
  });
  const cbcDec = rate(size, () => {
    const d = createDecipheriv("aes-256-cbc", key, iv);
    return d.update(cbc).length + d.final().length;
  });
  const ctr = rate(size, () => {
    const c = createCipheriv("aes-256-ctr", key, iv);
    return c.update(data).length + c.final().length;
  });
  const gcmEnc = rate(size, () => {
    const c = createCipheriv("aes-256-gcm", key, giv);
    const n = c.update(data).length + c.final().length;
    return n + c.getAuthTag().length;
  });
  const gcmDec = rate(size, () => {
    const d = createDecipheriv("aes-256-gcm", key, giv);
    d.setAuthTag(tag);
    return d.update(gct).length + d.final().length;
  });
  console.log(`size ${size} cbc-enc ${cbcEnc} cbc-dec ${cbcDec} ctr ${ctr} gcm-enc ${gcmEnc} gcm-dec ${gcmDec} MB/s`);
}
