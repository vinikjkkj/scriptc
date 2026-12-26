// The `family` option of an untyped tls.connect / net.connect options object picks the address family of a name (ioredis
// passes it with every dial); an IP literal is dialed as it is, and a value dns.lookup refuses throws Node's error.
import * as net from "node:net";
import * as tls from "node:tls";

const box = (v: unknown): any => v;

const server = net.createServer((c) => {
  c.on("error", () => {});
  c.end("hello");
});

function plain(label: string, host: string, family: unknown, port: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const s = net.connect(box({ host, port, family }));
    s.on("data", (d: Buffer) => console.log(label, "data", String(d), s.remoteAddress));
    s.on("error", (e) => console.log(label, "error", (e as NodeJS.ErrnoException).code));
    s.on("close", () => resolve());
  });
}

function secure(label: string, host: string, family: unknown, port: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const s = tls.connect(box({ host, port, family, rejectUnauthorized: false }));
    s.on("error", () => console.log(label, "error, the peer speaks no TLS"));
    s.on("close", () => resolve());
  });
}

server.listen(0, "127.0.0.1", async () => {
  const port = (server.address() as { port: number }).port;
  await plain("four", "localhost", 4, port);
  await plain("any", "localhost", 0, port);
  await plain("literal", "127.0.0.1", 6, port);
  await plain("text", "localhost", "IPv4", port);
  await secure("tls four", "localhost", 4, port);
  try {
    tls.connect(box({ host: "localhost", port, family: 5 }));
  } catch (e) {
    console.log((e as NodeJS.ErrnoException).code, (e as Error).message);
  }
  server.close();
});
