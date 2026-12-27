import { createConnection, createPool } from "mysql2/promise";
import * as net from "node:net";

// A MySQL server that answers the handshake and drops the connection when a query arrives, in the way the case asks.
let how = "destroy";

function packet(seq: number, body: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUIntLE(body.length, 0, 3);
  head[3] = seq;
  return Buffer.concat([head, body]);
}

const hello = Buffer.concat([
  Buffer.from([10]),
  Buffer.from("8.0.30\0"),
  Buffer.from([1, 0, 0, 0]),
  Buffer.from("abcdefgh"),
  Buffer.from([0, 0x09, 0x82, 33, 2, 0, 0x08, 0, 21, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
  Buffer.from("ijklmnopqrst\0"),
  Buffer.from("mysql_native_password\0"),
]);
const ok = Buffer.from([0, 0, 0, 2, 0, 0, 0]);

const server = net.createServer((s) => {
  let authed = false;
  s.on("error", () => {});
  s.write(packet(0, hello));
  s.on("data", (d: Buffer) => {
    if (!authed) {
      authed = true;
      s.write(packet((d[3] as number) + 1, ok));
      return;
    }
    if (how === "end") s.end();
    else if (how === "reset") s.resetAndDestroy();
    else s.destroy();
  });
});

function said(err: unknown): string {
  const e = err as NodeJS.ErrnoException & { fatal?: boolean };
  return `rejected ${e.code} fatal=${e.fatal} ${e.message}`;
}

async function one(port: number, mode: string, sql: string): Promise<void> {
  how = mode;
  const connection = await createConnection({ host: "127.0.0.1", port, user: "u", password: "p", disableEval: true });
  connection.on("error", (e: Error) => console.log(mode, "connection error", e.message));
  const first = connection.query(sql).then(() => "reached", said);
  const queued = connection.query("SELECT 2").then(() => "reached", said);
  console.log(mode, sql.length, "pending", await first);
  console.log(mode, sql.length, "queued", await queued);
  console.log(mode, sql.length, "after", await connection.query("SELECT 3").then(() => "reached", said));
  connection.destroy();
}

async function pooled(port: number, mode: string): Promise<void> {
  how = mode;
  const pool = createPool({ host: "127.0.0.1", port, user: "u", password: "p", connectionLimit: 1, disableEval: true });
  console.log(mode, "pool", await pool.query("SELECT 1").then(() => "reached", said));
  console.log(mode, "pool again", await pool.query("SELECT 2").then(() => "reached", said));
  await pool.end();
}

async function main(port: number): Promise<void> {
  const big = "SELECT '" + "x".repeat(8 << 20) + "'";
  for (const mode of ["destroy", "end", "reset"]) {
    await one(port, mode, "SELECT 1");
    await one(port, mode, big);
    await pooled(port, mode);
  }
  server.close();
  console.log("done");
}

server.listen(0, "127.0.0.1", () => {
  main((server.address() as net.AddressInfo).port).catch((e) => console.log("failed", (e as Error).message));
});
