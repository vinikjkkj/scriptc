import { connect } from "node:net";
import { Client, Pool } from "pg";

// Idle pooled connections dying under a pool, ROUNDS rounds of K: first ended by the server (pg_terminate_backend), then reset on the wire by
// pg-idle-proxy.mjs. pg-pool stamps err.client on the error, so where that error is also the socket's `errored`, client, socket and error form a ring.
// stdout is what both runtimes must agree on; the resident set (and, in a counter build, the live sockets and errors) goes to stderr at half and end.
const K = 20;
const ROUNDS = 100;
const config = { user: "postgres", password: "p", database: "postgres", host: "127.0.0.1", max: K };

function reset(): Promise<void> {
  return new Promise((resolve) => {
    const c = connect(6433, "127.0.0.1", () => c.write("rst"));
    c.on("data", () => {});
    c.on("close", () => resolve());
  });
}

// The server side's hand: one connection that ends the pool's backends.
const admin = new Pool({ ...config, port: 5432, max: 1 });

async function phase(name: string, port: number): Promise<void> {
  let first = true;
  const step = (what: string): void => {
    if (first) console.error("step", name, what);
  };
  step("start");
  const pool = new Pool({ ...config, port });
  step("pool made");
  let errors = 0;
  let stamped = 0;
  let same = 0;
  const codes = new Set<string>();
  let arrived: () => void = () => {};
  let want = 0;
  step("vars made");
  pool.on("error", (err: any, client: any) => {
    errors++;
    if (err.client === client) stamped++;
    if (client.connection.stream.errored === err) same++;
    codes.add(String(err.code));
    if (errors >= want) arrived();
  });
  for (let round = 1; round <= ROUNDS; round++) {
    const pending: Promise<any>[] = [];
    for (let i = 0; i < K; i++) pending.push(pool.connect());
    step("connects asked");
    const pids: number[] = [];
    const clients: any[] = [];
    for (const p of pending) {
      const c: any = await p;
      step("a client arrived");
      clients.push(c);
      pids.push(Number(c.processID));
    }
    step("pids read");
    for (const c of clients) c.release();
    step("released");
    want = round * K;
    const done = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    if (name === "term") for (const pid of pids) await admin.query("SELECT pg_terminate_backend($1)", [pid]);
    else await reset();
    step("backends ended");
    await done;
    step("errors arrived");
    first = false;
    if (round === ROUNDS / 2 || round === ROUNDS) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      console.error(name, "round", round, "rss", Math.round(process.memoryUsage.rss() / 1048576), "MB");
    }
  }
  await pool.end();
  console.log(name, "errors", errors, "stamped", stamped, "errored-is-err", same, "codes", [...codes].sort().join(","), "idle", pool.idleCount, "total", pool.totalCount);
}

async function main(): Promise<void> {
  // a lone Client's connect stopped the compiled program with "expected number at $, got Client": kept, on stderr, to name the step
  try {
    const lone = new Client({ ...config, port: 5432 });
    console.error("step lone client made");
    await lone.connect();
    console.error("step lone client connected");
    await lone.end();
    console.error("step lone client ended");
  } catch (e) {
    console.error("step lone client failed:", (e as Error).message);
  }
  await phase("term", 5432);
  await phase("rst", 6432);
  await admin.end();
  console.log("closed");
}
main().catch((e) => {
  console.log("failed", (e as Error).message);
  process.exit(1);
});
