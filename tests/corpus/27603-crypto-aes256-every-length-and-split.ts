// AES-256 CBC, CTR and GCM through createCipheriv at every length from 0 to 300 and around the block borders of larger
// messages, fed in uneven pieces: each mode's bytes go into one digest, and every message must come back.
import { createCipheriv, createDecipheriv, createHash } from "node:crypto";

const key = createHash("sha256").update("key").digest();
const iv16 = createHash("sha256").update("iv").digest().subarray(0, 16);
const iv12 = iv16.subarray(0, 12);
const aad = Buffer.from("additional data");

function message(len: number): Buffer {
  const b = Buffer.alloc(len);
  for (let i = 0; i < len; i++) b[i] = (i * 37 + len) & 255;
  return b;
}

function pieces(data: Buffer, first: number, f: (part: Buffer) => Buffer): Buffer[] {
  const out: Buffer[] = [];
  let at = 0;
  let step = first;
  while (at < data.length) {
    const n = Math.min(step, data.length - at);
    out.push(f(data.subarray(at, at + n)));
    at += n;
    step = ((step * 3) % 71) + 1;
  }
  return out;
}

const cbc = createHash("sha256");
const ctr = createHash("sha256");
const gcm = createHash("sha256");
let bad = 0;
let refused = 0;
const lengths: number[] = [];
for (let n = 0; n <= 300; n++) lengths.push(n);
for (const n of [1023, 1024, 4095, 4096, 4097, 8191, 8192, 8209, 65535, 65536, 65537]) lengths.push(n);

for (const len of lengths) {
  const plain = message(len);
  const first = 1 + (len % 23);

  const c = createCipheriv("aes-256-cbc", key, iv16);
  const cOut = Buffer.concat([...pieces(plain, first, (p) => c.update(p)), c.final()]);
  cbc.update(cOut);
  const d = createDecipheriv("aes-256-cbc", key, iv16);
  const dParts = pieces(cOut, first + 7, (p) => d.update(p));
  cbc.update(String(dParts.map((p) => p.length).join(",")));
  if (!Buffer.concat([...dParts, d.final()]).equals(plain)) bad++;

  const s = createCipheriv("aes-256-ctr", key, iv16);
  const sOut = Buffer.concat(pieces(plain, first, (p) => s.update(p)));
  ctr.update(sOut);
  const t = createDecipheriv("aes-256-ctr", key, iv16);
  if (!Buffer.concat(pieces(sOut, first + 11, (p) => t.update(p))).equals(plain)) bad++;

  const g = createCipheriv("aes-256-gcm", key, iv12);
  g.setAAD(aad);
  const gOut = Buffer.concat([...pieces(plain, first, (p) => g.update(p)), g.final()]);
  const tag = g.getAuthTag();
  gcm.update(gOut);
  gcm.update(tag);
  const h = createDecipheriv("aes-256-gcm", key, iv12);
  h.setAAD(aad);
  h.setAuthTag(tag);
  if (!Buffer.concat([...pieces(gOut, first + 5, (p) => h.update(p)), h.final()]).equals(plain)) bad++;
  const w = createDecipheriv("aes-256-gcm", key, iv12);
  w.setAAD(aad);
  const wrong = Buffer.from(tag);
  wrong[len % 16] = wrong[len % 16]! ^ 1;
  w.setAuthTag(wrong);
  pieces(gOut, first, (p) => w.update(p));
  try {
    w.final();
  } catch {
    refused++;
  }
}

console.log("messages", lengths.length, "bad", bad, "wrong tags refused", refused);
console.log("cbc", cbc.digest("hex"));
console.log("ctr", ctr.digest("hex"));
console.log("gcm", gcm.digest("hex"));
