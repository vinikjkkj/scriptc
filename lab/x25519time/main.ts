import { createPublicKey, diffieHellman, generateKeyPairSync } from "node:crypto";

const N = 8000;
let sink = 0;
let t = Date.now();
for (let i = 0; i < N; i++) {
  const { privateKey } = generateKeyPairSync("x25519");
  const jwk = privateKey.export({ format: "jwk" });
  sink += (jwk.x ?? "").length + (jwk.d ?? "").length;
}
const keygen = ((Date.now() - t) * 1e6) / N;
const a = generateKeyPairSync("x25519");
const b = generateKeyPairSync("x25519");
t = Date.now();
for (let i = 0; i < N; i++) sink += diffieHellman({ privateKey: a.privateKey, publicKey: b.publicKey }).length;
const dh = ((Date.now() - t) * 1e6) / N;
console.log(`keygen_export_ns=${keygen.toFixed(0)} dh_ns=${dh.toFixed(0)} sink=${sink}`);
