import https from "node:https";
import WebSocket from "ws";
import { SocksProxyAgent } from "socks-proxy-agent";

const port = Number(process.env.T_PORT);
// agent-base 6 types its Agent as an emitter, not an http.Agent: programs on these majors cast
const agent = new SocksProxyAgent(String(process.env.T_PROXY)) as any;

const ws = (): Promise<void> =>
  new Promise((done, fail) => {
    const socket = new WebSocket("wss://localhost:" + port + "/ws", { agent });
    socket.on("open", () => socket.send("hi"));
    socket.on("message", (data) => {
      console.log("ws", String(data));
      socket.close();
    });
    socket.on("close", () => done());
    socket.on("error", fail);
  });

const media = (method: string, body?: Buffer): Promise<void> =>
  new Promise((done, fail) => {
    const req = https.request({ host: "localhost", port, path: "/media", method, agent }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const all = Buffer.concat(chunks);
        console.log(method, res.statusCode, all.length, all.length < 32 ? all.toString() : String(all[100]));
        done();
      });
    });
    req.on("error", fail);
    req.end(body);
  });

const run = async (): Promise<void> => {
  for (let i = 0; i < 2; i++) {
    await ws();
    await media("POST", Buffer.alloc(300000, 1));
    await media("GET");
  }
  console.log("done");
  process.exit(0);
};
run().catch((error: unknown) => {
  console.log("failed", String(error));
  process.exit(1);
});
