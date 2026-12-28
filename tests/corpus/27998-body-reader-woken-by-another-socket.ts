// A body read with for await by a reader that asks a second connection something between chunks, as a handler that
// waits for its database does: the reader is woken from that socket's callback while its own body is still arriving.
// Server request bodies and client responses, direct http and https, every byte checked by position. Without the
// repair the two responses and the https request came out wrong; the plain http request was not hit, which does not
// show it safe (one function delivers all four).
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");

const size = 8 * 1024 * 1024 + 776;
const body = Buffer.alloc(size);
for (let i = 0; i < size; i++) body[i] = ((i >>> 2) >>> ((i & 3) * 8)) & 0xff;

const steps = [20000, 70000, 90000, 110000, 4096, 130000];

// writes the body a piece per turn of the loop, so that it keeps arriving while the reader is at work
function feed(write: (piece: Buffer) => void, end: () => void, first: number): void {
  let at = 0;
  let turn = first;
  const next = (): void => {
    const take = Math.min(steps[turn % steps.length]!, size - at);
    write(body.subarray(at, at + take));
    at += take;
    turn++;
    if (at < size) setImmediate(next);
    else end();
  };
  next();
}

let echoPort = 0;

async function readAsking(source: http.IncomingMessage, every: number): Promise<string> {
  const other = net.connect(echoPort, "127.0.0.1");
  let answered: () => void = () => {};
  other.on("data", () => answered());
  await new Promise<void>((done) => other.on("connect", () => done()));
  const ask = (): Promise<void> =>
    new Promise<void>((done) => {
      answered = done;
      other.write("?");
    });
  const got = Buffer.alloc(size + 65536);
  let total = 0;
  let chunks = 0;
  for await (const c of source) {
    const chunk = c as Buffer;
    if (total + chunk.length <= got.length) got.set(chunk, total);
    total += chunk.length;
    chunks++;
    if (chunks % every === 0) await ask();
  }
  other.destroy();
  const end = Math.min(total, size);
  let same = 0;
  while (same < end && got[same] === body[same]) same++;
  return total === size && same === size ? "ok" : "WRONG total " + total + " in order up to " + same;
}

const serve = (req: http.IncomingMessage, res: http.ServerResponse): void => {
  const n = Number(String(req.url).slice(2));
  if (req.method === "GET") {
    res.writeHead(200, { "content-length": size });
    feed((piece) => res.write(piece), () => res.end(), n);
    return;
  }
  readAsking(req, 1 + (n % 2)).then(
    (said: string) => res.end(said),
    (e: unknown) => res.end("failed " + String(e)),
  );
};

function port(server: net.Server): Promise<number> {
  return new Promise<number>((done) => {
    server.listen(0, "127.0.0.1", () => done((server.address() as { port: number }).port));
  });
}

function download(open: (answer: (res: http.IncomingMessage) => void) => void, every: number): Promise<string> {
  return new Promise<string>((done) => {
    open((res: http.IncomingMessage) => {
      readAsking(res, every).then(
        (said: string) => done(said),
        (e: unknown) => done("failed " + String(e)),
      );
    });
  });
}

function upload(open: (answer: (res: http.IncomingMessage) => void) => http.ClientRequest, first: number): Promise<string> {
  return new Promise<string>((done) => {
    const sent = open((res: http.IncomingMessage) => {
      let said = "";
      res.on("data", (d: Buffer) => {
        said += String(d);
      });
      res.on("end", () => done(said));
    });
    sent.on("error", (e: Error) => done("request error " + e.message));
    feed((piece) => sent.write(piece), () => sent.end(), first);
  });
}

async function main(): Promise<void> {
  const echo = net.createServer((c) => {
    c.on("error", () => {});
    c.on("data", (d: Buffer) => c.write(d));
  });
  echoPort = await port(echo);
  const plain = await port(http.createServer(serve));
  const secure = await port(https.createServer({ key, cert }, serve));

  for (let round = 0; round < 3; round++) {
    const down: Promise<string>[] = [];
    const up: Promise<string>[] = [];
    const downS: Promise<string>[] = [];
    const upS: Promise<string>[] = [];
    for (let i = 0; i < 4; i++) {
      const path = "/?" + i;
      down.push(download((answer) => http.get({ host: "127.0.0.1", port: plain, path, agent: false }, answer), 1 + (i % 2)));
      up.push(upload((answer) => http.request({ host: "127.0.0.1", port: plain, path, method: "POST", agent: false }, answer), i));
    }
    console.log(round, "http response", (await Promise.all(down)).join(" "));
    console.log(round, "http request", (await Promise.all(up)).join(" "));
    for (let i = 0; i < 4; i++) {
      const path = "/?" + i;
      downS.push(download((answer) => https.get({ host: "127.0.0.1", port: secure, path, ca, agent: false }, answer), 1 + (i % 2)));
      upS.push(upload((answer) => https.request({ host: "127.0.0.1", port: secure, path, method: "POST", ca, agent: false }, answer), i));
    }
    console.log(round, "https response", (await Promise.all(downS)).join(" "));
    console.log(round, "https request", (await Promise.all(upS)).join(" "));
  }
  process.exit(0);
}

main();
