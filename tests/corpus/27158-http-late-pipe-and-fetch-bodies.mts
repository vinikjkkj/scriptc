// pipe attached late, both sides; fetch over the same parser
import http from "node:http";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
const server = http.createServer(async (req, res) => {
  if (req.url === "/echo") {
    await new Promise<void>((r) => setTimeout(r, 10));
    req.pipe(res);
    return;
  }
  res.end("z".repeat(500000));
});
server.listen(0, async () => {
  const port = (server.address() as any).port;
  const body = "e".repeat(400000);
  const r = await fetch("http://127.0.0.1:" + String(port) + "/echo", { method: "POST", body });
  await new Promise<void>((done) => setTimeout(done, 20));
  console.log(r.status, (await r.text()).length);
  const r2 = await fetch("http://127.0.0.1:" + String(port) + "/big");
  console.log(r2.status, (await r2.arrayBuffer()).byteLength);
  server.close();
});
