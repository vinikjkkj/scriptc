// Sends messages from one byte to several MB over TLS to the port given, and compares what comes back.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as tls from "node:tls";

const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");
const sizes = [1, 2, 15, 16, 17, 31, 32, 33, 127, 128, 129, 255, 1000, 4096, 8191, 16383, 16384, 16385, 3 * 1024 * 1024 + 7];

function message(n: number): Buffer {
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) b[i] = (i * 31 + (i >>> 9) + n) & 255;
  return b;
}

const sent = createHash("sha256");
const back = createHash("sha256");
let at = 0;
let want = 0;
let got = 0;
const s = tls.connect({ port: Number(process.argv[2]), host: "127.0.0.1", ca, servername: "localhost" }, () => {
  next();
});
function next(): void {
  const data = message(sizes[at]!);
  at++;
  want += data.length;
  sent.update(data);
  s.write(data);
}
s.on("data", (d: Buffer) => {
  back.update(d);
  got += d.length;
  if (got < want) return;
  if (at < sizes.length) next();
  else s.end();
});
s.on("end", () => {
  console.log("echoed", got, sent.digest("hex") === back.digest("hex"));
});
