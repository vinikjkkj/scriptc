import mysql from "mysql2/promise";

const pool = mysql.createPool({
  host: process.env["ZAPO_TEST_MYSQL_HOST"] ?? "127.0.0.1",
  port: Number(process.env["ZAPO_TEST_MYSQL_PORT"] ?? 33417),
  user: "root",
  password: process.env["ZAPO_TEST_MYSQL_PASSWORD"] ?? "",
  database: "zapo_test",
  disableEval: true,
  typeCast: function (field: any, next: () => unknown) {
    if (field.type === "BLOB") {
      const buf = field.buffer();
      return buf === null ? null : new Uint8Array(buf);
    }
    return next();
  },
});

async function main(): Promise<void> {
  await pool.query("DROP TABLE IF EXISTS nulls_probe");
  await pool.query("CREATE TABLE nulls_probe (id INT PRIMARY KEY, a INT, b VARCHAR(32), c BLOB, d BIGINT, e VARCHAR(32), f DATETIME)");
  for (let i = 0; i < 64; i++) {
    await pool.execute("INSERT INTO nulls_probe VALUES (?, ?, ?, ?, ?, ?, ?)", [
      i,
      i % 2 === 0 ? null : i,
      i % 3 === 0 ? null : "b" + i,
      i % 4 === 0 ? null : Buffer.from("c" + i),
      i % 5 === 0 ? null : i * 1000,
      (i & 1) === 0 ? "e" + i : null,
      i % 7 === 0 ? null : "2026-01-02 03:04:05",
    ]);
  }
  for (let round = 0; round < 20; round++) {
    for (const sql of ["SELECT * FROM nulls_probe ORDER BY id", "SELECT e, a, c, b, f, d, id FROM nulls_probe ORDER BY id DESC"]) {
      const [rows] = await pool.execute(sql);
      if (round === 0) for (const row of rows as any[]) console.log(JSON.stringify(row));
      else console.log((rows as any[]).length);
    }
  }
  await pool.end();
}

main().catch((error) => {
  console.log(String(error));
  process.exit(1);
});
