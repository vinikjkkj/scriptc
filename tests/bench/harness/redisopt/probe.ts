// lab/dynmysql: one ioredis option set per run (argv[2]); prints what the SERVER saw of the connection (CLIENT INFO), compared with Node.
import Redis from "ioredis";

function make(which: string): Redis {
  if (which === "password") return new Redis({ host: "127.0.0.1", port: 6379, maxRetriesPerRequest: 1, retryStrategy: () => null, password: "pw", db: 3 });
  if (which === "acl") return new Redis({ host: "127.0.0.1", port: 6379, maxRetriesPerRequest: 1, retryStrategy: () => null, username: "bob", password: "bobpw", db: 3, connectionName: "probe" });
  if (which === "url") return new Redis("redis://:pw@127.0.0.1:6391/3", { maxRetriesPerRequest: 1 });
  if (which === "keepalive") return new Redis({ host: "127.0.0.1", port: 6379, maxRetriesPerRequest: 1, retryStrategy: () => null, password: "pw", keepAlive: 5000 });
  if (which === "nodelayoff") return new Redis({ host: "127.0.0.1", port: 6379, maxRetriesPerRequest: 1, retryStrategy: () => null, password: "pw", noDelay: false });
  if (which === "tls") return new Redis({ host: "127.0.0.1", port: 6390, maxRetriesPerRequest: 1, retryStrategy: () => null, password: "pw", db: 3, tls: { rejectUnauthorized: false } });
  if (which === "port") return new Redis({ host: "127.0.0.1", port: 6391, maxRetriesPerRequest: 1, retryStrategy: () => null, password: "pw" });
  return new Redis({ host: "127.0.0.1", port: 6379, maxRetriesPerRequest: 1, retryStrategy: () => null, password: "pw" });
}

async function main(): Promise<void> {
  const which = process.argv[2] ?? "plain";
  const r = make(which);
  r.on("error", (e: Error) => console.log("event error", e.message));
  try {
    await r.set("probe:" + which, "1");
    const info = String(await r.call("CLIENT", "INFO"));
    const seen = info.trim().split(" ").filter((f) => f.startsWith("db=") || f.startsWith("user=") || f.startsWith("name="));
    console.log(which, "server saw", seen.join(" "));
  } catch (e) {
    console.log(which, "failed", (e as Error).message);
  }
  r.disconnect();
  setTimeout(() => process.exit(0), 100);
}

setTimeout(() => {
  console.log("timed out");
  process.exit(0);
}, 8000).unref();
void main();
