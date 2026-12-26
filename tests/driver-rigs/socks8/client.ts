// A client that reaches its targets through a SOCKS5 proxy by way of http.Agent (socks-proxy-agent): keep-alive HTTPS to
// two hosts, a WebSocket (ws) over the same agent, and a request after an idle gap. psrv.mjs (on Node) is the proxy and
// the targets; every line printed here is compared with the same program run by Node.
import https from "node:https";
import { readFileSync } from "node:fs";
import { SocksProxyAgent } from "socks-proxy-agent";
import { WebSocket } from "ws";

const portA = Number(process.env["PORT_A"]);
const portB = Number(process.env["PORT_B"]);
const rounds = 20;
const ca = readFileSync(process.env["TLS_CERT"] ?? "cert.pem");
const seen = new Map<string, number>();
const count = (k: string): void => {
  seen.set(k, (seen.get(k) ?? 0) + 1);
};

const agent = new SocksProxyAgent(`socks5://127.0.0.1:${process.env["SOCKS"] ?? ""}`, { keepAlive: true });

const once = (port: number): Promise<void> =>
  new Promise((done) => {
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      setTimeout(done, 2);
    };
    const req = https.get({ host: "127.0.0.1", port, path: "/p", agent, ca, servername: "localhost" }, (res) => {
      res.on("data", () => {});
      res.on("end", () => {
        count(`end ${String(res.statusCode)}`);
        finish();
      });
      res.on("close", finish);
    });
    req.on("socket", () => {
      if (req.reusedSocket) count("reused");
    });
    req.on("error", (e) => {
      count(`req error ${e.message.slice(0, 60)}`);
      finish();
    });
    req.on("close", () => setTimeout(finish, 30));
  });

const talk = (port: number): Promise<void> =>
  new Promise((done) => {
    const ws = new WebSocket(`wss://127.0.0.1:${String(port)}`, { agent, ca, servername: "localhost" });
    ws.on("open", () => ws.send("hi"));
    ws.on("message", (m) => {
      count(`ws ${String(m)}`);
      ws.close();
    });
    ws.on("error", (e) => count(`ws error ${e.message.slice(0, 60)}`));
    ws.on("close", () => done());
  });

const report = (what: string): void => {
  const parts: string[] = [];
  for (const [k, v] of seen) parts.push(`${k}=${String(v)}`);
  seen.clear();
  console.log(what, parts.join(" | "));
};

async function main(): Promise<void> {
  for (let i = 0; i < rounds; i++) await once(portA);
  report("same host");
  await once(portB);
  await once(portA);
  report("other host");
  await talk(portA);
  await once(portA);
  report("ws after https");
  await new Promise<void>((r) => setTimeout(r, 400));
  await once(portA);
  report("after idle");
  agent.destroy();
}

void main();
