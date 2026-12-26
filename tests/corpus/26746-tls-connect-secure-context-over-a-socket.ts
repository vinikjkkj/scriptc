// The STARTTLS shape of database drivers: tls.connect({ socket, secureContext }), the trust anchors held by the context.
import * as fs from "node:fs";
import * as net from "node:net";
import * as tls from "node:tls";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");

const server = tls.createServer({ key, cert }, (c) => {
  c.on("data", (d: Buffer) => c.end("echo " + String(d)));
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const secureContext = tls.createSecureContext({ ca, cert: undefined, key: undefined, minVersion: "TLSv1.2" });
  const dial = (label: string, options: any, next: () => void) => {
    const raw = net.connect(port, "127.0.0.1", () => {
      let got = "";
      const secure = tls.connect({ ...options, socket: raw, servername: "localhost" }, () => {
        console.log(label, "secure", secure.authorized);
        secure.write("over");
      });
      secure.on("error", (e) => { console.log(label, "error", e.message); next(); });
      secure.on("data", (d: Buffer) => { got += String(d); });
      secure.on("end", () => { console.log(label, got); next(); });
    });
  };
  dial("context", { secureContext }, () => {
    dial("system roots", {}, () => server.close());
  });
});
