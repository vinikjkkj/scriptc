// tls.connect({ socket }) over a socket that already speaks TLS (an https:// proxy's tunnel to an https target).
import * as fs from "node:fs";
import * as net from "node:net";
import * as tls from "node:tls";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");
const big = "x".repeat(200000);

const target = tls.createServer({ key, cert }, (c) => {
  let got = "";
  c.on("data", (d: Buffer) => {
    got += String(d);
    if (got.endsWith("!")) c.end("echo " + got);
  });
});

target.listen(0, "127.0.0.1", () => {
  const targetPort = (target.address() as { port: number }).port;
  // the proxy: TLS on its own side, raw bytes to the target
  const proxy = tls.createServer({ key, cert }, (c) => {
    let up: net.Socket | null = null;
    let upEnded = false;
    c.on("data", (d: Buffer) => {
      if (up === null) {
        const s = net.connect(targetPort, "127.0.0.1", () => c.write("HTTP/1.1 200 OK\r\n\r\n"));
        s.on("data", (b: Buffer) => { c.write(b); });
        s.on("end", () => { upEnded = true; c.end(); });
        up = s;
      // the client's closing alert can arrive after the target ended the raw side: nothing is written there then
      } else if (!upEnded) up.write(d);
    });
  });
  proxy.listen(0, "127.0.0.1", () => {
    const proxyPort = (proxy.address() as { port: number }).port;
    let left = 2;
    const done = (): void => {
      if (--left === 0) { proxy.close(); target.close(); }
      else tunnel("second");
    };

    function tunnel(label: string): void {
      let replies = 0;
      const outer = tls.connect({ port: proxyPort, host: "127.0.0.1", ca, servername: "localhost" }, () => {
        outer.write("CONNECT localhost HTTP/1.1\r\n\r\n");
      });
      const onReply = (d: Buffer) => {
        replies++; // once: from the upgrade on, the stream belongs to the inner socket
        console.log(label, "proxy", String(d).split("\r\n")[0]);
        const more: any = { servername: "localhost" };
        const inner = tls.connect({ ...more, socket: outer, ca }, () => {
          console.log(label, "secure", inner.authorized);
          inner.write(big);
          inner.write("!");
        });
        let got = "";
        inner.on("data", (b: Buffer) => { got += String(b); });
        inner.on("end", () => {
          console.log(label, "end", got.length, got === "echo " + big + "!", replies);
          done();
        });
      };
      outer.on("data", onReply);
    }

    tunnel("first");
  });
});
