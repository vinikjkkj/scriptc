// client: the response body waits for a late consumer
import http from "node:http";
const server = http.createServer((q, s) => {
  if (q.url === "/big") { s.end("b".repeat(1000000)); return; }
  if (q.url === "/empty") { s.writeHead(204); s.end(); return; }
  s.write("hello ");
  s.end("world " + q.url);
});
function get(port: number, path: string): Promise<http.IncomingMessage> {
  return new Promise((resolve) => { http.get({ port, path }, resolve); });
}
function read(res: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let out = "";
    res.on("data", (d: Buffer) => { out += d.toString(); });
    res.on("end", () => resolve(out));
  });
}
server.listen(0, async () => {
  const port = (server.address() as any).port;
  const a = await get(port, "/a");
  console.log(a.complete, await read(a));
  const b = await get(port, "/b");
  await new Promise<void>((r) => setTimeout(r, 30));
  console.log(await read(b));
  const big = await get(port, "/big");
  await new Promise<void>((r) => setTimeout(r, 30));
  console.log(big.complete, (await read(big)).length);
  const e = await get(port, "/empty");
  console.log(e.statusCode, (await read(e)).length);
  const f = await get(port, "/f");
  await null;
  console.log("late", await read(f));
  const g = await get(port, "/g");
  g.resume();
  g.on("end", () => { console.log("resumed to end"); server.close(); });
});
