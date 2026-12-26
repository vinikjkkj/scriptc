// A large write over TLS 1.3 while the session tickets arrive: every byte reaches the peer exactly once.
import * as fs from "node:fs";
import * as tls from "node:tls";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");

// every offset holds different text, so a repeated or a missing record shows
const parts: string[] = [];
for (let i = 0; i < 300000; i++) parts.push(String(i));
const big = parts.join(";");

const firstDiff = (a: string, b: string) => {
  if (a === b) return -1;
  let k = 0;
  while (k < a.length && a[k] === b[k]) k++;
  return k;
};

const server = tls.createServer({ key, cert }, (c) => {
  let got = "";
  c.on("data", (d: Buffer) => {
    got += String(d);
    if (got.endsWith("!")) {
      console.log("server got", got.length, firstDiff(got, big + "!"));
      c.end(got);
    }
  });
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const s = tls.connect({ port, host: "127.0.0.1", ca, servername: "localhost" }, () => {
    s.write(big);
    s.write("!");
  });
  let got = "";
  s.on("data", (b: Buffer) => { got += String(b); });
  s.on("end", () => {
    console.log("client got", got.length, firstDiff(got, big + "!"));
    server.close();
  });
});
