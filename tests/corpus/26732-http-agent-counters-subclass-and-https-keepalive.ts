// Pool counters, a subclass that reuses, https keep-alive and a request timeout on a kept socket.
import * as http from "node:http";
import * as https from "node:https";
import * as fs from "node:fs";
import * as path from "node:path";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const count = (o: any): number => Object.values(o).reduce((n: number, l: any) => n + (l as unknown[]).length, 0);

let conns = 0;
function handler(q: http.IncomingMessage, s: http.ServerResponse): void {
  if (q.url === "/slow") { setTimeout(() => s.end("slow"), 60); return; }
  s.end("ok " + q.url);
}

function run(secure: boolean, port: number, agent: http.Agent, p: string, timeout = 0): Promise<string> {
  return new Promise((done) => {
    let out = "";
    const onres = (res: http.IncomingMessage): void => { res.on("data", (d: Buffer) => { out += d.toString(); }); };
    const r = secure
      ? https.request({ host: "127.0.0.1", port, path: p, agent, rejectUnauthorized: false }, onres)
      : http.request({ host: "127.0.0.1", port, path: p, agent, timeout }, onres);
    r.on("error", (e: any) => { out = "error " + e.code; });
    r.on("close", () => { setTimeout(() => done(out + (r.reusedSocket ? " reused" : "")), 5); });
    r.end();
  });
}

class Counting extends http.Agent {
  made = 0;
  kept = 0;
  again = 0;
  override createConnection(o: any, cb?: any): any { this.made++; return super.createConnection(o, cb); }
  override keepSocketAlive(s: any): any { this.kept++; return super.keepSocketAlive(s); }
  override reuseSocket(s: any, r: any): void { this.again++; super.reuseSocket(s, r); }
}

async function main(port: number, sport: number): Promise<void> {
  const a = new http.Agent({ keepAlive: true, maxSockets: 2 });
  const x = run(false, port, a, "/slow");
  const y = run(false, port, a, "/slow");
  const z = run(false, port, a, "/w");
  await sleep(20);
  console.log("busy", count(a.sockets), count(a.requests), count(a.freeSockets), a.totalSocketCount);
  console.log(await x, ";", await y, ";", await z);
  console.log("idle", count(a.sockets), count(a.requests), count(a.freeSockets), a.totalSocketCount, "conns", conns);
  a.destroy();
  await sleep(30);
  console.log("destroyed", count(a.freeSockets), a.totalSocketCount);

  conns = 0;
  const c = new Counting({ keepAlive: true });
  console.log(await run(false, port, c, "/1"));
  console.log(await run(false, port, c, "/2"));
  console.log("made", c.made, "kept", c.kept, "again", c.again, "conns", conns);
  c.destroy();

  conns = 0;
  const s = new https.Agent({ keepAlive: true });
  console.log(await run(true, sport, s, "/s1"));
  console.log(await run(true, sport, s, "/s2"));
  console.log("conns", conns);
  s.destroy();

  conns = 0;
  const t = new http.Agent({ keepAlive: true });
  console.log(await run(false, port, t, "/t1", 40));
  await sleep(100);
  console.log(await run(false, port, t, "/t2"));
  console.log("free", count(t.freeSockets), "conns", conns);
}

const dir = path.join(process.cwd(), "tests", "fixtures", "server", "certs");
const srv = http.createServer(handler);
const tsrv = https.createServer({ cert: fs.readFileSync(path.join(dir, "localhost.pem"), "utf8"), key: fs.readFileSync(path.join(dir, "localhost-key.pem"), "utf8") }, handler);
srv.on("connection", () => { conns++; });
tsrv.on("secureConnection", () => { conns++; });
srv.listen(0, "127.0.0.1", () => {
  tsrv.listen(0, "127.0.0.1", () => {
    main((srv.address() as { port: number }).port, (tsrv.address() as { port: number }).port).then(() => {
      console.log("end");
      srv.close();
      tsrv.close();
      process.exit(0);
    });
  });
});
