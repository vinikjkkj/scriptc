import net from "node:net";

// An unref'd socket that is destroyed closes like any other while only a timer is left to wait for: the pooled socket of a
// keep-alive agent is such a socket when the agent is destroyed. Every other handle is closed first, so no open descriptor
// runs the close by chance.
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const closed: string[] = [];
const accepted: net.Socket[] = [];

const server = net.createServer((c) => {
  c.on("error", () => {});
  c.on("close", () => closed.push("accepted"));
  accepted.push(c);
});

server.listen(0, "127.0.0.1", async () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const client: net.Socket = net.connect(port, "127.0.0.1");
  client.on("close", () => closed.push("client"));
  await new Promise<void>((done) => client.on("connect", () => done()));
  await sleep(50);
  server.unref();
  server.close();
  const alive = setInterval(() => {}, 1000);
  client.unref();
  for (const c of accepted) {
    c.unref();
    c.destroy();
  }
  client.destroy();
  await sleep(100);
  console.log("closed with a timer left:", closed.length, closed.indexOf("client") >= 0, closed.indexOf("accepted") >= 0);
  clearInterval(alive);
});
