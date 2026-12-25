// An imported PKCS8 X25519 key derives its public point on first use and keeps it: the RFC 7748 section 6.1 pairs, exported repeatedly, before and after the key takes part in key agreement.
import { createPrivateKey, createPublicKey, diffieHellman } from "node:crypto";

const PKCS8 = Buffer.from("302e020100300506032b656e04220420", "hex");
const SPKI = Buffer.from("302a300506032b656e032100", "hex");
const priv = (hex: string) => createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(hex, "hex")]), format: "der", type: "pkcs8" });
const pub = (raw: Buffer) => createPublicKey({ key: Buffer.concat([SPKI, raw]), format: "der", type: "spki" });
const hexOf = (s: string | undefined) => Buffer.from(s ?? "", "base64url").toString("hex");

const alice = priv("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a");
const bob = priv("5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb");
const out: string[] = [];
for (let i = 0; i < 3; i++) {
  const a = alice.export({ format: "jwk" });
  out.push(hexOf(a.x), hexOf(a.d), `${a.kty} ${a.crv}`);
}
// Bob agrees first and is exported afterwards.
const alicePub = pub(Buffer.from(alice.export({ format: "jwk" }).x ?? "", "base64url"));
out.push(diffieHellman({ privateKey: bob, publicKey: alicePub }).toString("hex"));
const bobX = bob.export({ format: "jwk" }).x ?? "";
out.push(hexOf(bobX));
const bobPub = pub(Buffer.from(bobX, "base64url"));
out.push(diffieHellman({ privateKey: alice, publicKey: bobPub }).toString("hex"));
out.push(diffieHellman({ privateKey: alice, publicKey: bobPub }).toString("hex"));
out.push(hexOf(bobPub.export({ format: "jwk" }).x), `${bobPub.export({ format: "jwk" }).d === undefined}`);
console.log(out.join("\n"));
