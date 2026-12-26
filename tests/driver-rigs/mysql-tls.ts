import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createConnection, type RowDataPacket } from "mysql2/promise";

// mysql2 over TLS (the STARTTLS upgrade: tls.connect over the open socket, a secureContext holding the CA) against the
// workflow's mysql service: a query, a large INSERT and the same bytes read back. Every printed line is compared with Node's.
async function main(): Promise<void> {
  const ssl = { ca: readFileSync(process.env.MYSQL_CA as string, "utf8") };
  const conn = await createConnection({ host: "127.0.0.1", port: 3306, user: "root", password: "p", database: "d", ssl });
  const [status] = await conn.query<RowDataPacket[]>("SHOW SESSION STATUS LIKE 'Ssl_cipher'");
  console.log("tls", (status[0].Value as string).length > 0);
  await conn.query("DROP TABLE IF EXISTS big");
  await conn.query("CREATE TABLE big (id INT PRIMARY KEY, body LONGBLOB NOT NULL)");
  const parts: string[] = [];
  for (let i = 0; i < 600000; i++) parts.push(String(i));
  const body = Buffer.from(parts.join(";"));
  const sha = createHash("sha256").update(body).digest("hex");
  for (let id = 1; id <= 3; id++) {
    await conn.query("INSERT INTO big (id, body) VALUES (?, ?)", [id, body]);
    const [rows] = await conn.execute<RowDataPacket[]>("SELECT LENGTH(body) AS n, SHA2(body, 256) AS h FROM big WHERE id = ?", [id]);
    const row = rows[0];
    console.log("insert", id, row.n, row.h === sha);
  }
  const [back] = await conn.query<RowDataPacket[]>("SELECT body FROM big WHERE id = ?", [3]);
  console.log("select", createHash("sha256").update(back[0].body as Buffer).digest("hex") === sha);
  await conn.query("DROP TABLE big");
  await conn.end();
  console.log("closed");
}
main().catch((e) => console.log("failed", (e as Error).message));
