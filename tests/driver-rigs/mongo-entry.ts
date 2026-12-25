// @zapo-js/store-mongo run without a server: every store and cache of the bundle constructed, then the calls its own code answers before any query
// (argument checks and empty batches). Nothing connects. The lines are deterministic and the run compares them with Node's.
import { createMongoStore } from "@zapo-js/store-mongo";

const ttl = { retryMs: 1000, groupMetadataMs: 1000, chatMetadataMs: 1000, deviceListMs: 1000, messageSecretMs: 1000 };

function bundle(collectionPrefix: string, retryMs: number) {
  return createMongoStore({
    db: {
      uri: "mongodb://127.0.0.1:1/?serverSelectionTimeoutMS=100",
      database: "wa",
      options: { maxPoolSize: 2, appName: "mongorig" },
    },
    collectionPrefix,
    cacheTtlMs: { ...ttl, retryMs },
    slowOperationThresholdMs: 250,
  });
}

async function attempt(label: string, run: () => Promise<unknown>): Promise<void> {
  try {
    console.log(label, JSON.stringify(await run()) ?? "done");
  } catch (e) {
    console.log(label, "threw", (e as Error).message);
  }
}

async function main(): Promise<void> {
  const store = bundle("t_", 1000);
  const sid = "s1";
  let n = 0;
  for (const k of Object.keys(store.stores)) {
    const f = (store.stores as Record<string, (s: string) => object>)[k];
    if (f(sid)) n++;
  }
  for (const k of Object.keys(store.caches)) {
    const f = (store.caches as Record<string, (s: string) => object>)[k];
    if (f(sid)) n++;
  }
  console.log(n, store.db.databaseName);

  const preKey = store.stores.preKey(sid);
  await attempt("prekeys 0", () => preKey.getOrGenPreKeys(0, (keyId) => ({ keyId, keyPair: { pubKey: new Uint8Array(1), privKey: new Uint8Array(1) } })));
  await attempt("prekeys by no id", () => preKey.getPreKeysById([]));
  await attempt("identities of nobody", () => store.stores.identity(sid).getRemoteIdentities([]));
  await attempt("no identities set", () => store.stores.identity(sid).setRemoteIdentities([]));
  await attempt("no contacts", () => store.stores.contacts(sid).upsertBatch([]));
  await attempt("no messages", () => store.stores.messages(sid).upsertBatch([]));
  await attempt("no secrets read", () => store.caches.messageSecret(sid).getBatch([]));
  await attempt("no secrets written", () => store.caches.messageSecret(sid).setBatch([]));
  await attempt("no device lists read", () => store.caches.deviceList(sid).getUserDevicesBatch([]));
  await attempt("no device lists written", () => store.caches.deviceList(sid).upsertUserDevicesBatch([]));

  await attempt("bad prefix", async () => bundle("bad-prefix", 1000).stores.auth(sid) !== null);
  await attempt("zero ttl", async () => bundle("t_", 0).caches.retry(sid) !== null);
  await store.destroy();
}
main().catch((e) => console.log("failed", (e as Error).message));
