// A private key's public point (export of jwk `x`) is computed with a fixed-base comb; a shared secret with the base point u=9 runs the ladder. Both must give the same bytes as Node for the clamping edges and for thousands of scalars.
import { createHash, createPrivateKey, createPublicKey, diffieHellman } from "node:crypto";

const PKCS8 = Buffer.from("302e020100300506032b656e04220420", "hex");
const base = createPublicKey({ key: Buffer.from("302a300506032b656e032100" + "09" + "00".repeat(31), "hex"), format: "der", type: "spki" });
let mismatches = 0;

function publicOf(raw: Buffer): string {
  const key = createPrivateKey({ key: Buffer.concat([PKCS8, raw]), format: "der", type: "pkcs8" });
  const comb = Buffer.from(key.export({ format: "jwk" }).x ?? "", "base64url").toString("hex");
  if (comb !== diffieHellman({ privateKey: key, publicKey: base }).toString("hex")) mismatches++;
  return comb;
}

// Clamping edges: the low three bits and the top bit are dropped, bit 254 is forced, so several of these name one scalar.
const edges = [
  "00".repeat(32),
  "07" + "00".repeat(30) + "80",
  "08" + "00".repeat(31),
  "00".repeat(31) + "40",
  "ff".repeat(32),
  "f8" + "ff".repeat(30) + "7f",
  "f7" + "ff".repeat(31),
  "01" + "00".repeat(31),
  "00".repeat(31) + "3f",
  "edd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010",
  "ecd3f55c1a631258d69cf7a2def9de1400000000000000000000000000000010",
  "68a3ae873d8fc192b0e4be174ffd6ff5000000000000000000000000000000a0",
  "88".repeat(32),
  "77".repeat(32),
];
for (const e of edges) console.log(e.slice(0, 4), publicOf(Buffer.from(e, "hex")));

// One set bit in every position.
for (let bit = 0; bit < 256; bit++) {
  const raw = Buffer.alloc(32);
  raw[bit >> 3] = 1 << (bit & 7);
  publicOf(raw);
}

const all = createHash("sha256");
let seed = Buffer.from("scriptc fixed base", "utf8");
for (let i = 0; i < 4000; i++) {
  seed = createHash("sha256").update(seed).digest();
  all.update(publicOf(seed));
}
console.log("digest", all.digest("hex"));
console.log("mismatches", mismatches);
