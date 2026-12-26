// createPrivateKey and createPublicKey over DER that is not a key: Node reports
// OpenSSL's decoder errors, one per way of being wrong.
import { createPrivateKey, createPublicKey, generateKeyPairSync, decapsulate, encapsulate } from "node:crypto";

const hex = (s: string): Buffer => Buffer.from(s.replace(/ /g, ""), "hex");

function show(label: string, run: () => unknown): void {
  try {
    run();
    console.log(label, "accepted");
  } catch (e) {
    const x = e as Error & { code?: string; library?: string; reason?: string; opensslErrorStack?: string[] };
    console.log(label, x.constructor.name, x.name, x.code ?? "-", JSON.stringify(x.message), x.library ?? "-", x.reason ?? "-");
    console.log("  keys", Object.keys(x).join(","), "| stack", JSON.stringify(x.opensslErrorStack ?? null));
  }
}

const kem = generateKeyPairSync("ml-kem-1024");
const kemPriv = kem.privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
const kemPub = kem.publicKey.export({ format: "der", type: "spki" }) as Buffer;
const x = generateKeyPairSync("x25519").privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
const zero32 = "07".repeat(32);

const priv = (label: string, der: Buffer): void =>
  show("private " + label, () => createPrivateKey({ key: der, format: "der", type: "pkcs8" }));
const pub = (label: string, der: Buffer): void =>
  show("public " + label, () => createPublicKey({ key: der, format: "der", type: "spki" }));

priv("empty", Buffer.alloc(0));
priv("one byte", Buffer.alloc(1));
priv("ten zeros", Buffer.alloc(10));
priv("hundred zeros", Buffer.alloc(100));
priv("ten ff", Buffer.alloc(10, 255));
priv("length past the end", hex("30 20 02 01 00"));
priv("indefinite and empty", hex("30 80 00 00"));
priv("an integer", hex("02 01 00"));
priv("empty sequence", hex("30 00"));
priv("version only", hex("30 03 02 01 00"));
priv("version is not an integer", hex("30 03 04 01 00"));
priv("member past the sequence", hex("30 05 02 7f 00 00 00"));
priv("algorithm is empty", hex("30 05 02 01 00 30 00"));
priv("algorithm has no identifier", hex("30 08 02 01 00 30 03 02 01 01"));
priv("no key", hex("30 0a 02 01 00 30 05 06 03 2b 65 6e"));
priv("unknown algorithm", hex("30 2e 02 01 00 30 05 06 03 2b 65 7f 04 22 04 20 " + zero32));
priv("version five", hex("30 2e 02 01 05 30 05 06 03 2b 65 6e 04 22 04 20 " + zero32));
priv("x25519 with parameters", hex("30 30 02 01 00 30 07 06 03 2b 65 6e 05 00 04 22 04 20 " + zero32));
priv("x25519 key not an octet string", hex("30 0f 02 01 00 30 05 06 03 2b 65 6e 04 03 02 01 01"));
priv("x25519 key of 31 bytes", hex("30 2d 02 01 00 30 05 06 03 2b 65 6e 04 21 04 1f " + "07".repeat(31)));
priv("x25519 with no key bytes", hex("30 0c 02 01 00 30 05 06 03 2b 65 6e 04 00"));
priv("something after the fields", hex("30 30 02 01 00 30 05 06 03 2b 65 6e 04 22 04 20 " + zero32 + " 05 00"));
priv("x25519 with bytes after it", Buffer.concat([x, hex("01 02")]));
priv("ml-kem cut short by one", kemPriv.subarray(0, kemPriv.length - 1));
priv("ml-kem cut at 100", kemPriv.subarray(0, 100));
priv("ml-kem with a byte after it", Buffer.concat([kemPriv, hex("00")]));
const flipped = Buffer.from(kemPriv);
flipped[flipped.length - 40] = flipped[flipped.length - 40]! ^ 1;
priv("ml-kem with a flipped bit", flipped);
priv("a public key", kemPub);
priv("sealed, no passphrase", hex("30 0a 30 05 06 03 2b 65 6e 04 01 00"));
priv("sealed, algorithm empty", hex("30 04 30 00 04 00"));
priv("sealed, a bit string for the data", hex("30 0a 30 05 06 03 2b 65 6e 03 01 00"));
priv("primitive sequence for the version", hex("30 03 10 01 00"));
priv("constructed version", hex("30 0a 22 01 00 30 05 06 03 2b 65 6e"));
priv("length of three bytes past the end", hex("30 0a 02 01 00 30 05 06 83 2b 65 6e"));
priv("version with no contents", hex("30 02 02 00"));
priv("version with padding", hex("30 04 02 02 00 01"));
priv("identifier that does not end", hex("30 08 02 01 00 30 03 06 01 ff"));
priv("parameters as a primitive sequence", hex("30 30 02 01 00 30 07 06 03 2b 65 6e 10 00 04 22 04 20 " + zero32));
priv("parameters and a bad inner tag", hex("30 30 02 01 00 30 07 06 03 2b 65 6e 05 00 04 22 05 20 " + zero32));
priv("key in two pieces", hex("30 32 02 01 00 30 05 06 03 2b 65 6e 24 26 04 02 04 20 04 20 " + zero32));
priv("public key on version one", hex("30 51 02 01 01 30 05 06 03 2b 65 70 04 22 04 20 " + zero32 + " 81 21 00 " + zero32));
priv("public key on version zero", hex("30 51 02 01 00 30 05 06 03 2b 65 70 04 22 04 20 " + zero32 + " 81 21 00 " + zero32));
priv("indefinite lengths", hex("30 80 02 01 00 30 80 06 03 2b 65 6e 00 00 04 22 04 20 " + zero32 + " 00 00"));
priv("indefinite and unterminated", hex("30 80 02 01 00 30 05 06 03 2b 65 6e 04 22 04 20 " + zero32));
const later = Buffer.from(kemPriv);
later[6] = 1;
priv("ml-kem as version one", later);
const inner = Buffer.from(kemPriv);
inner[24] = 0;
priv("ml-kem with a wrong inner header", inner);

pub("empty", Buffer.alloc(0));
pub("one byte", hex("30"));
pub("ten zeros", Buffer.alloc(10));
pub("ten ff", Buffer.alloc(10, 255));
pub("length past the end", hex("30 20 02 01 00"));
pub("empty sequence", hex("30 00"));
pub("algorithm only", hex("30 07 30 05 06 03 2b 65 6e"));
pub("key is not a bit string", hex("30 0a 30 05 06 03 2b 65 6e 04 01 00"));
pub("unknown algorithm", hex("30 2a 30 05 06 03 2b 65 7f 03 21 00 " + zero32));
pub("x25519 key of 31 bytes", hex("30 29 30 05 06 03 2b 65 6e 03 20 00 " + "07".repeat(31)));
pub("something after the key", hex("30 2c 30 05 06 03 2b 65 6e 03 21 00 " + zero32 + " 05 00"));
pub("ml-kem cut short by one", kemPub.subarray(0, kemPub.length - 1));
pub("ml-kem with a byte after it", Buffer.concat([kemPub, hex("00")]));
const coeff = Buffer.from(kemPub);
coeff.fill(255, 22, 30);
pub("ml-kem coefficient out of range", coeff);
pub("a private key", kemPriv);
pub("indefinite and unterminated", hex("30 80 30 05 06 03 2b 65 6e 03 21 00 " + zero32));
pub("indefinite", hex("30 80 30 05 06 03 2b 65 6e 03 21 00 " + zero32 + " 00 00"));
pub("bit string with no contents", hex("30 09 30 05 06 03 2b 65 6e 03 00"));
pub("eight unused bits", hex("30 2a 30 05 06 03 2b 65 6e 03 21 08 " + zero32));
pub("three unused bits", hex("30 2a 30 05 06 03 2b 65 6e 03 21 03 " + zero32));
pub("sequence not constructed", hex("10 03 02 01 00"));

const sealed = encapsulate(kem.publicKey).ciphertext;
show("decapsulate a short ciphertext", () => decapsulate(kem.privateKey, sealed.subarray(0, 10)));
show("decapsulate a long ciphertext", () => decapsulate(kem.privateKey, Buffer.concat([sealed, hex("01")])));
const ed = generateKeyPairSync("ed25519");
show("decapsulate with ed25519", () => decapsulate(ed.privateKey, sealed));
show("encapsulate to ed25519", () => encapsulate(ed.publicKey));
