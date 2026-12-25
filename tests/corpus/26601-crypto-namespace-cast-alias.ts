// A builtin namespace taken through a type cast into a const is the same module object: zapo-js 1.14.0's ML-KEM shim
// reads node:crypto through a declared interface because the pinned @types/node predates encapsulate/decapsulate.
import * as nodeCrypto from "node:crypto";
import type { KeyObject } from "node:crypto";
import { promisify } from "node:util";

interface Encapsulation {
  readonly sharedKey: Buffer;
  readonly ciphertext: Buffer;
}
type Alg = "ml-kem-512" | "ml-kem-1024";
interface KemApi {
  generateKeyPairSync(type: Alg): { publicKey: KeyObject; privateKey: KeyObject };
  generateKeyPair(type: Alg, callback: (err: Error | null, publicKey: KeyObject, privateKey: KeyObject) => void): void;
  encapsulate?: (key: KeyObject) => Encapsulation;
  decapsulate?: (key: KeyObject, ciphertext: Uint8Array) => Buffer;
}

const api = nodeCrypto as unknown as KemApi;
const generateKeyPairAsync = promisify(api.generateKeyPair) as unknown as (
  type: Alg,
) => Promise<{ publicKey: KeyObject; privateKey: KeyObject }>;

function hasNative(): boolean {
  return typeof api.encapsulate === "function" && typeof api.decapsulate === "function";
}

function roundTrip(pair: { publicKey: KeyObject; privateKey: KeyObject }): void {
  if (!api.encapsulate || !api.decapsulate) {
    throw new Error("no kem");
  }
  const sent = api.encapsulate(pair.publicKey);
  console.log(sent.ciphertext.length, sent.sharedKey.length, api.decapsulate(pair.privateKey, sent.ciphertext).equals(sent.sharedKey));
}

async function main(): Promise<void> {
  console.log(hasNative(), !api.encapsulate, typeof api.decapsulate !== "function");
  const algorithms: Alg[] = ["ml-kem-512", "ml-kem-1024"];
  for (const algorithm of algorithms) {
    roundTrip(api.generateKeyPairSync(algorithm));
    roundTrip(await generateKeyPairAsync(algorithm));
  }
}
void main();
