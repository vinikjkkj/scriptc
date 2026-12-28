// A 4 MB body read slowly (for await with a timer between chunks) arrives byte for byte: over a plain socket, a TLS socket,
// http, https, and https through an http:// and an https:// CONNECT proxy. Every word of the body names its own offset, so
// a piece that is out of place says where it came from.
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as tls from "node:tls";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");

const size = 4 * 1024 * 1024 + 776;
const body = Buffer.alloc(size);
for (let i = 0; i < size; i++) body[i] = ((i >>> 2) >>> ((i & 3) * 8)) & 0xff;

const respond = (_q: http.IncomingMessage, res: http.ServerResponse): void => {
  res.writeHead(200, { "content-length": size });
  res.end(body);
};
const secureOrigin = https.createServer({ key, cert }, respond);
const plainOrigin = http.createServer(respond);
const rawOrigin = net.createServer((c) => {
  c.on("error", () => {});
  c.end(body);
});
const tlsOrigin = tls.createServer({ key, cert }, (c) => {
  c.on("error", () => {});
  c.end(body);
});

// one CONNECT request, then raw bytes both ways; the same for the plain and the TLS proxy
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

// an agent that hands the request a socket already made, as https-proxy-agent does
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

function sleep(ms: number): Promise<void> {
  return new Promise<void>((done) => setTimeout(done, ms));
}

// where each run of bytes really belongs: every aligned word is the offset it was sent from, divided by four
function report(label: string, got: Buffer, total: number, chunks: number): void {
  const said: string[] = [];
  let start = -1;
  let shift = 0;
  const end = Math.min(total, size) - 3;
  for (let at = 0; at < end; at += 4) {
    const from = (got[at]! | (got[at + 1]! << 8) | (got[at + 2]! << 16)) * 4;
    const off = from - at;
    if (off !== shift || (start < 0 && off !== 0)) {
      if (said.length < 6) said.push("at " + at + " came the bytes of " + from);
      shift = off;
      start = at;
    }
  }
  if (total === size && said.length === 0) console.log(label, "ok");
  else {
    console.log(label, "WRONG total", total, "of", size);
    for (const line of said) console.log("  " + line);
  }
  if (chunks < 0) console.log(chunks);
}

async function slowly(label: string, source: http.IncomingMessage): Promise<void> {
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
  report(label, got, total, chunks);
}

// a socket is not iterable here: the slow reader pauses it every fourth chunk
function overSocket(label: string, socket: net.Socket): Promise<void> {
  return new Promise<void>((done) => {
    const got = Buffer.alloc(size + 65536);
    let total = 0;
    let chunks = 0;
    socket.on("data", (chunk: Buffer) => {
      if (total + chunk.length <= got.length) got.set(chunk, total);
      total += chunk.length;
      chunks++;
      if (chunks % 4 === 0) {
        socket.pause();
        setTimeout(() => socket.resume(), 5);
      }
    });
    socket.on("end", () => {
      report(label, got, total, chunks);
      done();
    });
  });
}

function overRequest(label: string, request: (answer: (res: http.IncomingMessage) => void) => http.ClientRequest): Promise<void> {
  return new Promise<void>((done) => {
    const sent = request((res: http.IncomingMessage) => {
      slowly(label, res).then(
        () => done(),
        (e: unknown) => {
          console.log(label, "failed", String(e));
          done();
        },
      );
    });
    sent.on("error", (e: Error) => {
      console.log(label, "request error", e.message);
      done();
    });
    sent.end();
  });
}

// the socket inside a CONNECT tunnel, the proxy's reply read the way https-proxy-agent reads it: 'readable' and read()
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

async function main(): Promise<void> {
  const raw = await port(rawOrigin);
  const secureRaw = await port(tlsOrigin);
  const plain = await port(plainOrigin);
  const secure = await port(secureOrigin);
  const viaPlain = await port(plainProxy);
  const viaSecure = await port(tlsProxy);

  await overSocket("socket", net.connect(raw, "127.0.0.1"));
  await overSocket("tls socket", tls.connect({ port: secureRaw, host: "127.0.0.1", ca, servername: "localhost" }));
  await overRequest("http", (answer) => http.request({ host: "127.0.0.1", port: plain, path: "/", agent: false }, answer));
  await overRequest("https", (answer) => https.request({ host: "127.0.0.1", port: secure, path: "/", ca, agent: false }, answer));
  const first = await through(false, viaPlain, secure);
  await overRequest("https via http proxy", (answer) => https.request({ path: "/", agent: new GivenAgent(first) }, answer));
  first.destroy();
  const second = await through(true, viaSecure, secure);
  await overRequest("https via https proxy", (answer) => https.request({ path: "/", agent: new GivenAgent(second) }, answer));
  second.destroy();
  await overSocket("tls socket via https proxy", await through(true, viaSecure, secureRaw));
  process.exit(0);
}

main();
