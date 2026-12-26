// server: the body waits for a late consumer
import http from "node:http";
import { readFile } from "node:fs/promises";
let n = 0;
const server = http.createServer(async (req, res) => {
  const which = req.url ?? "";
  if (which === "/null") await null;
  else if (which === "/timer") await new Promise<void>((r) => setTimeout(r, 20));
  else if (which === "/lookup") await readFile(process.execPath).then(() => {});
  else await new Promise<void>((r) => setImmediate(r));
  let size = 0;
  req.on("data", (d: Buffer) => { size += d.length; });
  req.on("end", () => { res.end(which + " " + String(size) + " " + String(req.complete)); });
});
function post(port: number, path: string, chunks: number, size: number): Promise<string> {
  return new Promise((resolve) => {
    const req = http.request({ port, path, method: "POST" }, (res) => {
      let out = "";
      res.on("data", (d: Buffer) => { out += d.toString(); });
      res.on("end", () => resolve(out));
    });
    const piece = "x".repeat(size);
    for (let i = 1; i < chunks; i++) req.write(piece);
    req.end(piece);
  });
}
server.listen(0, async () => {
  const port = (server.address() as any).port;
  console.log(await post(port, "/null", 1, 5));
  console.log(await post(port, "/timer", 5, 100));
  console.log(await post(port, "/lookup", 3, 10));
  console.log(await post(port, "/timer", 16, 65536));
  server.close();
});
