// server: never reading the body, answering late, reading it after a timer
import http from "node:http";
const server = http.createServer(async (req, res) => {
  if (req.url === "/skip") {
    res.end("skipped");
    return;
  }
  if (req.url === "/late-skip") {
    await new Promise<void>((r) => setTimeout(r, 10));
    res.end("late-skipped");
    return;
  }
  await new Promise<void>((r) => setTimeout(r, 10));
  let text = "";
  await new Promise<void>((r) => { req.on("data", (c: Buffer) => { text += c.toString(); }); req.on("end", () => r()); });
  res.end("read " + String(text.length));
});
// keep-alive reuse is driven by raw sockets below (compiled clients do not pool)
function send(port: number, path: string, body: string): Promise<string> {
  return new Promise((resolve) => {
    const req = http.request({ port, path, method: "POST" }, (res) => {
      let out = "";
      res.on("data", (d: Buffer) => { out += d.toString(); });
      res.on("end", () => resolve(out));
    });
    req.end(body);
  });
}
server.listen(0, async () => {
  const port = (server.address() as any).port;
  console.log(await send(port, "/skip", "abc"));
  console.log(await send(port, "/read", "abcdef"));
  console.log(await send(port, "/late-skip", "y".repeat(200000)));
  console.log(await send(port, "/read", "zz"));
  server.close();
});
