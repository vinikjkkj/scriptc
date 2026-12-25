// node:crypto ML-KEM (FIPS 203) and the KeyObject DER forms: every printed value is deterministic (keys come from fixed
// seeds; decapsulating a ciphertext that was never produced answers the implicit-rejection secret), so a differential run
// checks the arithmetic and the framing byte for byte.
import { createHash, createPrivateKey, createPublicKey, decapsulate, encapsulate, generateKeyPairSync } from "node:crypto";

const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex").slice(0, 32);

function pattern(n: number): Buffer {
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) b[i] = (i * 31 + 7) & 0xff;
  return b;
}

// the seed-only PKCS#8 form: 0x30 0x54, version, AlgorithmIdentifier 2.16.840.1.101.3.4.4.<arc>, [0] seed
function seedKey(arc: number): Buffer {
  const head = Buffer.from("3054020100300b0609608648016503040400" + "04428040", "hex");
  head[17] = arc;
  const seed = Buffer.alloc(64);
  for (let i = 0; i < 64; i++) seed[i] = (arc * 17 + i) & 0xff;
  return Buffer.concat([head, seed]);
}

function level(arc: number, ctLen: number, spkiPrefix: string): void {
  const priv = createPrivateKey({ key: seedKey(arc), format: "der", type: "pkcs8" });
  const pkcs8 = priv.export({ format: "der", type: "pkcs8" });
  console.log("pkcs8", pkcs8.length, pkcs8.subarray(0, 30).toString("hex"), sha(pkcs8));
  // both-form import and expanded-only import of the same key
  const again = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  console.log(again.export({ format: "der", type: "pkcs8" }).equals(pkcs8));
  console.log("reject", sha(decapsulate(priv, pattern(ctLen))), sha(decapsulate(again, pattern(ctLen))));

  // the public half comes from the encapsulation key stored inside the decapsulation key
  const ekOffset = pkcs8.length - (ctLen === 768 ? 1632 : ctLen === 1088 ? 2400 : 3168) + (ctLen === 768 ? 768 : ctLen === 1088 ? 1152 : 1536);
  const ekLen = ctLen === 768 ? 800 : ctLen === 1088 ? 1184 : 1568;
  const spki = Buffer.concat([Buffer.from(spkiPrefix, "hex"), pkcs8.subarray(ekOffset, ekOffset + ekLen)]);
  const pub = createPublicKey({ key: spki, format: "der", type: "spki" });
  const spkiOut = pub.export({ format: "der", type: "spki" });
  console.log("spki", spkiOut.length, spkiOut.equals(spki), sha(spkiOut));
  const sent = encapsulate(pub);
  console.log(sent.ciphertext.length, sent.sharedKey.length, decapsulate(priv, sent.ciphertext).equals(sent.sharedKey));
  const self = encapsulate(priv);
  console.log(decapsulate(priv, self.ciphertext).equals(self.sharedKey));
  try {
    decapsulate(priv, pattern(ctLen - 1));
  } catch (e) {
    console.log((e as Error).message);
  }
  try {
    decapsulate(pub, pattern(ctLen));
  } catch (e) {
    console.log((e as Error).name, (e as Error).message);
  }
  try {
    pub.export({ format: "der", type: "pkcs8" });
  } catch (e) {
    console.log((e as Error).name, (e as Error).message);
  }
  try {
    priv.export({ format: "der", type: "spki" });
  } catch (e) {
    console.log((e as Error).name, (e as Error).message);
  }
}

level(1, 768, "30820332300b060960864801650304040103820321" + "00");
level(2, 1088, "308204b2300b0609608648016503040402038204a1" + "00");
level(3, 1568, "30820632300b060960864801650304040303820621" + "00");

// generated pairs: only shapes and agreement are printable
for (const name of ["ml-kem-512", "ml-kem-768", "ml-kem-1024"] as const) {
  const pair = generateKeyPairSync(name);
  const spki = pair.publicKey.export({ format: "der", type: "spki" });
  const pkcs8 = pair.privateKey.export({ format: "der", type: "pkcs8" });
  const sent = encapsulate(createPublicKey({ key: spki, format: "der", type: "spki" }));
  const got = decapsulate(createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" }), sent.ciphertext);
  console.log(name, spki.length, pkcs8.length, got.equals(sent.sharedKey));
}

// X25519 keys: the DER forms, and encapsulate/decapsulate as DHKEM(X25519, HKDF-SHA256)
const xPriv = createPrivateKey({
  key: Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), pattern(32)]),
  format: "der",
  type: "pkcs8",
});
console.log(xPriv.export({ format: "der", type: "pkcs8" }).toString("hex"));
console.log("dhkem", decapsulate(xPriv, pattern(32)).toString("hex"));
const x = generateKeyPairSync("x25519");
console.log(x.publicKey.export({ format: "der", type: "spki" }).length);
const xs = encapsulate(x.publicKey);
console.log(xs.ciphertext.length, xs.sharedKey.length, decapsulate(x.privateKey, xs.ciphertext).equals(xs.sharedKey));
