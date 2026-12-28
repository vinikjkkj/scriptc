// The other directions of a slow reader: a server reading an uploaded body with for await (http and https, direct and
// through a CONNECT proxy), a response piped to a slow writer, and a body cut off while the reader lags.
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as tls from "node:tls";
import { Writable } from "node:stream";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");

const size = 4 * 1024 * 1024 + 776;
const body = Buffer.alloc(size);
for (let i = 0; i < size; i++) body[i] = ((i >>> 2) >>> ((i & 3) * 8)) & 0xff;

function sleep(ms: number): Promise<void> {
  return new Promise<void>((done) => setTimeout(done, ms));
}

// how many of the received bytes are where they were sent from, counting from the start
function inOrder(got: Buffer, total: number): number {
  const end = Math.min(total, size);
  for (let at = 0; at < end; at++) if (got[at] !== body[at]) return at;
  return end;
}

function verdict(got: Buffer, total: number): string {
  const same = inOrder(got, total);
  return total === size && same === size ? "ok" : "WRONG total " + total + " in order up to " + same;
}

async function readSlowly(source: http.IncomingMessage): Promise<string> {
  const got = Buffer.alloc(size + 65536);
  let total = 0;
  let chunks = 0;
  for await (const c of source) {
    const chunk = c as Buffer;
    if (total + chunk.length <= got.length) got.set(chunk, total);
    total += chunk.length;
    chunks++;
    if (chunks % 4 === 0) await sleep(5);
  }
  return verdict(got, total);
}

const upload = (req: http.IncomingMessage, res: http.ServerResponse): void => {
  if (req.method === "GET") {
    if (req.url === "/cut") {
      res.writeHead(200, { "content-length": size });
      res.write(body.subarray(0, 1024 * 1024));
      setTimeout(() => res.destroy(), 200);
    } else {
      res.writeHead(200, { "content-length": size });
      res.end(body);
    }
    return;
  }
  readSlowly(req).then(
    (said: string) => res.end(said),
    (e: unknown) => res.end("failed " + String(e)),
  );
};
const secureOrigin = https.createServer({ key, cert }, upload);
const plainOrigin = http.createServer(upload);

const tunnel = (c: net.Socket): void => {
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
};
const plainProxy = net.createServer(tunnel);
const tlsProxy = tls.createServer({ key, cert }, tunnel);

class GivenAgent extends https.Agent {
  given: tls.TLSSocket;
  constructor(given: tls.TLSSocket) {
    super();
    this.given = given;
  }
  createConnection(_options: any, _callback?: any): any {
    return this.given;
  }
}

function through(secure: boolean, proxyPort: number, originPort: number): Promise<tls.TLSSocket> {
  return new Promise<tls.TLSSocket>((done) => {
    const connectLine = "CONNECT localhost:" + originPort + " HTTP/1.1\r\n\r\n";
    const after = (outer: any): void => {
      const onReadable = (): void => {
        const reply = outer.read() as Buffer | null;
        if (reply === null) {
          outer.once("readable", onReadable);
          return;
        }
        const more: any = { servername: "localhost" };
        done(tls.connect({ ...more, socket: outer, ca }));
      };
      outer.once("readable", onReadable);
    };
    if (secure) {
      const outer = tls.connect({ port: proxyPort, host: "127.0.0.1", ca, servername: "localhost" }, () => {
        outer.write(connectLine);
      });
      after(outer);
    } else {
      const outer = net.connect(proxyPort, "127.0.0.1", () => {
        outer.write(connectLine);
      });
      after(outer);
    }
  });
}

function port(server: net.Server): Promise<number> {
  return new Promise<number>((done) => {
    server.listen(0, "127.0.0.1", () => done((server.address() as { port: number }).port));
  });
}

// the request's answer is one short line from the server
function send(label: string, request: (answer: (res: http.IncomingMessage) => void) => http.ClientRequest): Promise<void> {
  return new Promise<void>((done) => {
    const sent = request((res: http.IncomingMessage) => {
      let said = "";
      res.on("data", (d: Buffer) => {
        said += String(d);
      });
      res.on("end", () => {
        console.log(label, said);
        done();
      });
    });
    sent.on("error", (e: Error) => {
      console.log(label, "request error", e.message);
      done();
    });
    sent.end(body);
  });
}

function piped(label: string, plain: number): Promise<void> {
  return new Promise<void>((done) => {
    http.get({ host: "127.0.0.1", port: plain, path: "/", agent: false }, (res: http.IncomingMessage) => {
      const got = Buffer.alloc(size + 65536);
      let total = 0;
      const sink = new Writable({
        highWaterMark: 1024,
        write(chunk: any, _encoding: any, callback: any): void {
          const part = chunk as Buffer;
          if (total + part.length <= got.length) got.set(part, total);
          total += part.length;
          setTimeout(callback, 1);
        },
      });
      sink.on("finish", () => {
        console.log(label, verdict(got, total));
        done();
      });
      res.pipe(sink);
    });
  });
}

// how much is read before the error is a matter of timing; that it is in order is not
function cut(label: string, plain: number): Promise<void> {
  return new Promise<void>((done) => {
    http.get({ host: "127.0.0.1", port: plain, path: "/cut", agent: false }, (res: http.IncomingMessage) => {
      const got = Buffer.alloc(size);
      let total = 0;
      const read = async (): Promise<void> => {
        let chunks = 0;
        for await (const c of res) {
          const chunk = c as Buffer;
          got.set(chunk, total);
          total += chunk.length;
          chunks++;
          if (chunks % 2 === 0) await sleep(20);
        }
      };
      read().then(
        () => {
          console.log(label, "ended without an error after", total);
          done();
        },
        (e: any) => {
          console.log(label, "in order", inOrder(got, total) === total, String(e.code));
          done();
        },
      );
    });
  });
}

async function main(): Promise<void> {
  const plain = await port(plainOrigin);
  const secure = await port(secureOrigin);
  const viaPlain = await port(plainProxy);
  const viaSecure = await port(tlsProxy);

  await send("upload http", (answer) => http.request({ host: "127.0.0.1", port: plain, path: "/", method: "POST", agent: false }, answer));
  await send("upload https", (answer) => https.request({ host: "127.0.0.1", port: secure, path: "/", method: "POST", ca, agent: false }, answer));
  const first = await through(false, viaPlain, secure);
  await send("upload via http proxy", (answer) => https.request({ path: "/", method: "POST", agent: new GivenAgent(first) }, answer));
  first.destroy();
  const second = await through(true, viaSecure, secure);
  await send("upload via https proxy", (answer) => https.request({ path: "/", method: "POST", agent: new GivenAgent(second) }, answer));
  second.destroy();
  await piped("piped", plain);
  await cut("cut", plain);
  process.exit(0);
}

main();
