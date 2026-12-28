// A large body downloaded over TLS inside an https:// proxy's TLS tunnel arrives whole and in order, however it is consumed.
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as tls from "node:tls";
import { Writable } from "node:stream";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");

const size = 4 * 1024 * 1024 + 777;
const body = Buffer.alloc(size);
for (let i = 0; i < size; i++) body[i] = (i * 13 + (i >>> 11) + 5) & 0xff;

const origin = https.createServer({ key, cert }, (q, res) => {
  if (q.url === "/close") res.writeHead(200, { "content-length": size, connection: "close" });
  else res.writeHead(200, { "content-length": size });
  res.end(body);
});
// the proxy: TLS on its own side, one CONNECT request, then raw bytes both ways
const proxy = tls.createServer({ key, cert }, (c) => {
  c.on("error", () => {});
  c.once("data", (d: Buffer) => {
    const up = net.connect(Number(String(d).split(" ")[1]!.split(":")[1]), "127.0.0.1", () => {
      c.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      up.pipe(c);
      c.pipe(up);
    });
    up.on("error", () => c.destroy());
    c.on("close", () => up.destroy());
  });
});

// an agent that hands the request the socket already inside the tunnel, as https-proxy-agent does
class TunnelAgent extends https.Agent {
  inner: tls.TLSSocket;
  constructor(inner: tls.TLSSocket) {
    super();
    this.inner = inner;
  }
  createConnection(_options: any, _callback?: any): any {
    return this.inner;
  }
}

type Mode = "flow" | "pause" | "slow-pipe" | "iterate";

// where the received bytes first leave the sent ones; -1 = nowhere
function firstDifference(got: Buffer): number {
  const end = Math.min(got.length, size);
  for (let i = 0; i < end; i++) if (got[i] !== body[i]) return i;
  return got.length === size ? -1 : end;
}

function download(proxyPort: number, originPort: number, path: string, mode: Mode, done: (verdict: string) => void): void {
  const outer = tls.connect({ port: proxyPort, host: "127.0.0.1", ca, servername: "localhost" }, () => {
    outer.write("CONNECT localhost:" + originPort + " HTTP/1.1\r\n\r\n");
  });
  // the proxy's reply is read the way https-proxy-agent reads it: 'readable' and read()
  const onReadable = (): void => {
    const reply = outer.read() as Buffer | null;
    if (reply === null) {
      outer.once("readable", onReadable);
      return;
    }
    const more: any = { servername: "localhost" };
    const inner = tls.connect({ ...more, socket: outer, ca });
    const request = https.request({ path, agent: new TunnelAgent(inner) }, (res: http.IncomingMessage) => {
      const chunks: Buffer[] = [];
      let seen = 0;
      let early = -1;
      // each chunk is checked as it arrives and again after all of them: a chunk that changes later shows here
      const take = (d: Buffer): void => {
        for (let i = 0; i < d.length && early < 0; i++) if (seen + i >= size || d[i] !== body[seen + i]) early = seen + i;
        seen += d.length;
        chunks.push(d);
      };
      const finish = (): void => {
        const at = firstDifference(Buffer.concat(chunks));
        inner.destroy();
        done(at < 0 && early < 0 ? "ok" : "length " + seen + " differs on arrival at " + early + " at the end at " + at);
      };
      if (mode === "flow") {
        res.on("data", take);
        res.on("end", finish);
      } else if (mode === "pause") {
        res.on("data", (d: Buffer) => {
          take(d);
          res.pause();
          setImmediate(() => res.resume());
        });
        res.on("end", finish);
      } else if (mode === "slow-pipe") {
        const sink = new Writable({
          highWaterMark: 1024,
          write(chunk: any, _encoding: any, callback: any): void {
            take(chunk as Buffer);
            setImmediate(callback);
          },
        });
        sink.on("finish", finish);
        res.pipe(sink);
      } else {
        const all = async (): Promise<void> => {
          for await (const d of res) {
            take(d as Buffer);
            await new Promise<void>((go) => setImmediate(go));
          }
          finish();
        };
        all().catch((e: unknown) => done("error " + String(e)));
      }
    });
    request.on("error", (e: Error) => done("request error " + e.message));
    request.end();
  };
  outer.once("readable", onReadable);
  outer.on("error", (e: Error) => done("tunnel error " + e.message));
}

origin.listen(0, "127.0.0.1", () => {
  const originPort = (origin.address() as { port: number }).port;
  proxy.listen(0, "127.0.0.1", () => {
    const proxyPort = (proxy.address() as { port: number }).port;
    const modes: Mode[] = ["flow", "pause", "slow-pipe", "iterate"];
    const paths = ["/keep", "/close"];
    const rounds = 6;
    let at = 0;
    const next = (): void => {
      if (at === modes.length * paths.length) {
        proxy.close();
        origin.close();
        process.exit(0);
      }
      const mode = modes[Math.floor(at / paths.length)]!;
      const path = paths[at % paths.length]!;
      at++;
      let round = 0;
      const bad: string[] = [];
      const one = (): void => {
        download(proxyPort, originPort, path, mode, (verdict) => {
          if (verdict !== "ok") bad.push(round + ": " + verdict);
          if (++round < rounds) return one();
          console.log(mode, path, bad.length === 0 ? "ok x" + rounds : bad.join("; "));
          next();
        });
      };
      one();
    };
    next();
  });
});
