// Small writes over TLS into a peer that is not reading yet: the queue grows while a record is pending, and no byte is lost.
import * as fs from "node:fs";
import * as tls from "node:tls";
const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");
const parts: string[] = [];
for (let i = 0; i < 40000; i++) parts.push(String(i).padStart(9, "0") + "|" + "y".repeat(490));
const all = parts.join("");
const server = tls.createServer({ key, cert }, (c) => {
  let got = "";
  c.pause();
  setTimeout(() => { c.resume(); }, 1500);
  c.on("data", (d: Buffer) => {
    got += String(d);
    if (got.endsWith("!")) {
      let k = 0;
      while (k < all.length && got[k] === all[k]) k++;
      console.log("server got", got.length - all.length - 1, k === all.length ? -1 : k);
      c.end("ok");
    }
  });
});
server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const s = tls.connect({ port, host: "127.0.0.1", ca, servername: "localhost" }, () => {
    let i = 0;
    const tick = setInterval(() => {
      for (let j = 0; j < 400 && i < parts.length; j++) s.write(parts[i++]);
      if (i === parts.length) { clearInterval(tick); s.write("!"); }
    }, 5);
  });
  s.on("data", (b: Buffer) => {});
  s.on("end", () => { clearTimeout(guard); server.close(); });
  const guard = setTimeout(() => { console.log("timeout"); process.exit(1); }, 15000);
});
