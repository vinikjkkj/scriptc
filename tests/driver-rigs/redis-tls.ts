import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Redis } from "ioredis";

// ioredis over TLS against the TLS redis the workflow starts: a query, large values written back to back and read back.
// Every printed line is compared with Node's.
async function main(): Promise<void> {
  const tls = { ca: readFileSync(process.env.REDIS_CA as string, "utf8") };
  const r = new Redis({ host: "localhost", port: 6380, tls, lazyConnect: true, maxRetriesPerRequest: 1 });
  await r.connect();
  console.log("status", r.status);
  console.log("ping", await r.ping());
  const parts: string[] = [];
  for (let i = 0; i < 600000; i++) parts.push(String(i));
  const body = parts.join(";");
  const sha = createHash("sha256").update(body).digest("hex");
  const keys = ["tls:1", "tls:2", "tls:3"];
  console.log("set", JSON.stringify(await Promise.all(keys.map((k) => r.set(k, body)))));
  for (const k of keys) {
    const got = await r.get(k);
    console.log("get", k, got !== null && got.length, got !== null && createHash("sha256").update(got).digest("hex") === sha);
  }
  await r.del(...keys);
  await r.quit();
  console.log("closed");
  // The options as an application writes them for a server it does not verify: a database, no reconnecting.
  const u = new Redis({ host: "127.0.0.1", port: 6380, db: 3, maxRetriesPerRequest: 1, retryStrategy: () => null, tls: { rejectUnauthorized: false } });
  u.on("error", (e: Error) => console.log("event error", e.message));
  console.log("unverified", await u.ping(), await u.set("tls:u", "1"), await u.get("tls:u"));
  await u.del("tls:u");
  await u.quit();
  // TLS over a local socket path, which a relay carries to the same server.
  const p = new Redis({ path: "/tmp/redis-tls.sock", maxRetriesPerRequest: 1, retryStrategy: () => null, tls: { rejectUnauthorized: false } });
  p.on("error", (e: Error) => console.log("path error", e.message));
  console.log("over a path", await p.ping());
  await p.quit();
}
main().catch((e) => console.log("failed", (e as Error).message));
