import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Client } from "pg";

// pg over TLS (SSLRequest, then tls.connect over the open socket) against the workflow's postgres service: a query, a large
// INSERT and the same bytes read back. Every printed line is compared with Node's.
async function main(): Promise<void> {
  const ssl = { ca: readFileSync(process.env.PG_CA as string, "utf8") };
  const client = new Client({ host: "localhost", port: 5432, user: "postgres", password: "p", database: "postgres", ssl });
  await client.connect();
  const status = await client.query("SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()");
  console.log("tls", status.rows[0].ssl === true);
  await client.query("DROP TABLE IF EXISTS big");
  await client.query("CREATE TABLE big (id INT PRIMARY KEY, body BYTEA NOT NULL)");
  const parts: string[] = [];
  for (let i = 0; i < 600000; i++) parts.push(String(i));
  const body = Buffer.from(parts.join(";"));
  const sha = createHash("sha256").update(body).digest("hex");
  for (let id = 1; id <= 3; id++) {
    await client.query("INSERT INTO big (id, body) VALUES ($1, $2)", [id, body]);
    const row = (await client.query("SELECT length(body) AS n, encode(sha256(body), 'hex') AS h FROM big WHERE id = $1", [id])).rows[0];
    console.log("insert", id, row.n, row.h === sha);
  }
  const back = await client.query("SELECT body FROM big WHERE id = $1", [3]);
  console.log("select", createHash("sha256").update(back.rows[0].body as Buffer).digest("hex") === sha);
  await client.query("DROP TABLE big");
  await client.end();
  console.log("closed");
}
main().catch((e) => console.log("failed", (e as Error).message));
