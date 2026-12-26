// zapo dialing a host whose first address never answers: hole.test is 2001:db8::2 (a dummy link that drops) then
// 127.0.0.1 (/etc/hosts). Three dials, as users make them: the global WebSocket, `ws` behind an http.Agent, and `ws`
// through an https-proxy-agent whose proxy is that host. Each prints whether the listener was reached inside 2 s.
import * as dns from "node:dns";
import * as http from "node:http";
import * as net from "node:net";

import { HttpsProxyAgent } from "https-proxy-agent";
import { createStore, WaClient } from "zapo-js";

const say = (line: string): void => console.log(`app ${line}`);

let reached: (() => void) | null = null;

function dial(form: string, url: string, agent: http.Agent | undefined): Promise<void> {
  return new Promise<void>((done) => {
    const client = new WaClient({
      store: createStore(),
      sessionId: form,
      connectTimeoutMs: 4000,
      chatSocketUrls: [url],
      ...(agent === undefined ? {} : { proxy: { ws: agent } }),
    });
    const started = Date.now();
    let settled = false;
    const finish = (line: string): void => {
      if (settled) return;
      settled = true;
      reached = null;
      say(`${form} ${line}`);
      console.error(`${form} elapsed ${Date.now() - started} ms`);
      void client.disconnect().then(() => done(), () => done());
    };
    reached = () => finish(Date.now() - started < 2000 ? "reached" : "reached late");
    const limit = setTimeout(() => finish("never reached"), 8000);
    limit.unref();
    client.connect().then(
      () => finish("connected"),
      () => finish("connect failed first"),
    );
  });
}

async function main(): Promise<void> {
  const server = net.createServer((socket) => {
    socket.on("error", () => {});
    const hit = reached;
    socket.destroy();
    if (hit !== null) hit();
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", () => ready()));
  const port = (server.address() as { port: number }).port;
  dns.lookup("hole.test", { all: true }, (error, answers) => {
    say(`lookup ${error === null ? answers.map((a) => a.address).join(" ") : "failed"}`);
  });
  await dial("native", `ws://hole.test:${port}/ws/chat`, undefined);
  await dial("agent", `ws://hole.test:${port}/ws/chat`, new http.Agent());
  await dial("proxy", "ws://127.0.0.1:1/ws/chat", new HttpsProxyAgent(`http://hole.test:${port}`));
  server.close();
  process.exit(0);
}

main().catch((error: unknown) => {
  say(`failed ${String(error)}`);
  process.exit(1);
});
