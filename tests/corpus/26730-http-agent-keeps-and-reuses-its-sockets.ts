// http.Agent keeps and reuses sockets by Node's rules: connections are counted on the server.
import * as http from "node:http";

let conns = 0;
let served = 0;
const srv = http.createServer((q, s) => {
  served++;
  if (q.url === "/close") s.setHeader("Connection", "close");
  s.end("ok " + q.url);
});
srv.on("connection", () => { conns++; });

function get(port: number, agent: http.Agent, path: string): Promise<string> {
  return new Promise((done) => {
    const r = http.get({ host: "127.0.0.1", port, path, agent }, (res) => {
      let body = "";
      
      res.on("data", (d: Buffer) => { body += d.toString(); });
      res.on("end", () => { log.push("end " + path); });
    });
    r.on("socket", () => { log.push("socket " + path + " reused=" + r.reusedSocket); });
    r.on("error", (e: any) => { log.push("error " + path + " " + e.code); done("error"); });
    r.on("close", () => { log.push("close " + path); setTimeout(() => done(path), 10); });
  });
}
const log: string[] = [];
function flush(label: string): void {
  console.log(label, "conns", conns, log.join(" | "));
  log.length = 0;
  conns = 0;
}

async function main(port: number): Promise<void> {
  const ka = new http.Agent({ keepAlive: true });
  ka.on("free", () => log.push("free"));
  await get(port, ka, "/a");
  await get(port, ka, "/b");
  await get(port, ka, "/c");
  flush("sequential");
  await get(port, ka, "/close");
  await get(port, ka, "/d");
  flush("server-close");
  ka.destroy();

  const one = new http.Agent({ keepAlive: true, maxSockets: 1 });
  await Promise.all([get(port, one, "/q1"), get(port, one, "/q2"), get(port, one, "/q3")]);
  flush("maxSockets1");
  one.destroy();

  const many = new http.Agent({ keepAlive: true, maxFreeSockets: 1 });
  await Promise.all([get(port, many, "/m1"), get(port, many, "/m2"), get(port, many, "/m3")]);
  log.length = 0;
  await Promise.all([get(port, many, "/m4"), get(port, many, "/m5")]);
  console.log("maxFree1 conns", conns);
  log.length = 0;
  conns = 0;
  many.destroy();

  const total = new http.Agent({ keepAlive: true, maxTotalSockets: 2, scheduling: "fifo" });
  await Promise.all([get(port, total, "/t1"), get(port, total, "/t2"), get(port, total, "/t3"), get(port, total, "/t4")]);
  console.log("total2 conns", conns);
  log.length = 0;
  conns = 0;
  total.destroy();

  const idle = new http.Agent({ keepAlive: true, timeout: 80 });
  await get(port, idle, "/i1");
  await new Promise<void>((r) => setTimeout(r, 250));
  await get(port, idle, "/i2");
  flush("idle-timeout");
  idle.destroy();

  const plain = new http.Agent({ keepAlive: false });
  await get(port, plain, "/n1");
  await get(port, plain, "/n2");
  flush("no-keepalive");
}

srv.keepAliveTimeout = 5000;
srv.listen(0, "127.0.0.1", () => {
  const port = (srv.address() as { port: number }).port;
  main(port).then(() => {
    srv.close();
    console.log("served", served);
  });
});
