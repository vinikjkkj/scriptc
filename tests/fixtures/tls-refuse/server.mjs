import { readFileSync } from "node:fs";
import https from "node:https";

const pem = (name) => readFileSync(`tests/fixtures/server/certs/${name}.pem`);
const refuse = (req, res) => {
  res.writeHead(413, { connection: "close", "content-length": "7" });
  res.end("too big");
};
const options = { key: pem("localhost-key"), cert: pem("localhost") };
const newest = https.createServer(options, refuse);
const older = https.createServer({ ...options, maxVersion: "TLSv1.2" }, refuse);
newest.listen(0, "127.0.0.1", () =>
  older.listen(0, "127.0.0.1", () => console.log("PORT", newest.address().port, older.address().port)));
