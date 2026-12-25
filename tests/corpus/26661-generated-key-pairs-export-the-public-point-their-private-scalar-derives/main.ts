// Generated key pairs keep the public point from the draw: every export of the private and public halves must equal what a fresh import of the same `d` derives, for both curves, sync and promisified.
import { createPrivateKey, createPublicKey, diffieHellman, generateKeyPair, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { promisify } from "node:util";

const generate = promisify(generateKeyPair);
const PKCS8_X = Buffer.from("302e020100300506032b656e04220420", "hex");
const PKCS8_ED = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_X = Buffer.from("302a300506032b656e032100", "hex");

function check(label: string, prefix: Buffer, privateKey: KeyObject, publicKey: KeyObject): void {
  const first = privateKey.export({ format: "jwk" });
  const again = privateKey.export({ format: "jwk" });
  const other = publicKey.export({ format: "jwk" });
  const fresh = createPrivateKey({ key: Buffer.concat([prefix, Buffer.from(first.d ?? "", "base64url")]), format: "der", type: "pkcs8" }).export({ format: "jwk" });
  console.log(label, first.x === again.x, first.x === other.x, first.x === fresh.x, first.d === fresh.d, (first.x ?? "").length, (first.d ?? "").length);
}

function agree(a: KeyObject, b: KeyObject): void {
  const x = Buffer.from(b.export({ format: "jwk" }).x ?? "", "base64url");
  const bPub = createPublicKey({ key: Buffer.concat([SPKI_X, x]), format: "der", type: "spki" });
  const one = diffieHellman({ privateKey: a, publicKey: bPub });
  const y = Buffer.from(a.export({ format: "jwk" }).x ?? "", "base64url");
  const aPub = createPublicKey({ key: Buffer.concat([SPKI_X, y]), format: "der", type: "spki" });
  console.log("agree", one.equals(diffieHellman({ privateKey: b, publicKey: aPub })));
}

async function main(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    const a = generateKeyPairSync("x25519");
    const b = await generate("x25519");
    check("x25519 sync", PKCS8_X, a.privateKey, a.publicKey);
    check("x25519 async", PKCS8_X, b.privateKey, b.publicKey);
    agree(a.privateKey, b.privateKey);
    const e = generateKeyPairSync("ed25519");
    const f = await generate("ed25519");
    const msg = Buffer.from(`message ${i}`);
    console.log("ed25519 sign before export", verify(null, msg, e.publicKey, sign(null, msg, e.privateKey)));
    check("ed25519 sync", PKCS8_ED, e.privateKey, e.publicKey);
    check("ed25519 async", PKCS8_ED, f.privateKey, f.publicKey);
    console.log("ed25519 sign after export", verify(null, msg, f.publicKey, sign(null, msg, f.privateKey)), verify(null, msg, e.publicKey, sign(null, msg, f.privateKey)));
  }
  // Two draws in one tick: each pair keeps its own point.
  const [p, q] = await Promise.all([generate("x25519"), generate("x25519")]);
  check("first", PKCS8_X, p.privateKey, p.publicKey);
  check("second", PKCS8_X, q.privateKey, q.publicKey);
  console.log("distinct", p.publicKey.export({ format: "jwk" }).x !== q.publicKey.export({ format: "jwk" }).x);
}
main();
