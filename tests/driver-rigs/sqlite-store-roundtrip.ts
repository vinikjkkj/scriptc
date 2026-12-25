import { WaIdentitySqliteStore, WaPreKeySqliteStore } from "@zapo-js/store-sqlite";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function bytes(n: number, fill: number): Uint8Array {
  return new Uint8Array(n).fill(fill);
}

async function main(): Promise<void> {
  const path = join(tmpdir(), `scr-ns-store-${process.pid}.sqlite`);
  const options = { path, sessionId: "session-node", driver: "node" as const };
  const identity = new WaIdentitySqliteStore(options);
  const preKeys = new WaPreKeySqliteStore(options);
  const alice = { user: "5511900000001", server: "s.whatsapp.net", device: 0 };
  const bob = { user: "5511900000002", server: "s.whatsapp.net", device: 3 };
  await identity.setRemoteIdentities([
    { address: alice, identityKey: bytes(32, 1) },
    { address: bob, identityKey: bytes(32, 2) },
  ]);
  console.log(await identity.getRemoteIdentity(alice));
  console.log(await identity.getRemoteIdentities([bob, alice]));
  await preKeys.putPreKey({ keyId: 42, keyPair: { pubKey: bytes(32, 7), privKey: bytes(32, 8) }, uploaded: false });
  const stored = await preKeys.getPreKeyById(42);
  console.log(stored?.keyId, stored?.keyPair.pubKey, stored?.uploaded);
  await preKeys.setServerHasPreKeys(true);
  console.log(await preKeys.getServerHasPreKeys());
  console.log((await preKeys.consumePreKeyById(42))?.keyId);
  console.log(await preKeys.getPreKeyById(42));
  await identity.destroy();
  await preKeys.destroy();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
}

main();
