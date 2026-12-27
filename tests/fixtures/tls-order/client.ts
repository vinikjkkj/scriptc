// Connects to the port given with the default suites and prints what was negotiated.
import * as fs from "node:fs";
import * as tls from "node:tls";

const box = (v: unknown): any => v;

const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");
const s = tls.connect({ port: Number(process.argv[2]), host: "127.0.0.1", ca, servername: "localhost" }, () => {
  console.log(box(s).getCipher().name, box(s).getProtocol());
  s.end();
});
s.on("data", () => {});
s.on("error", () => {
  console.log("refused");
});
