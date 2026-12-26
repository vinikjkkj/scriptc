// server: Expect 100-continue read late; the client aborting while the handler waits
import http from "node:http";
import net from "node:net";
const server = http.createServer(async (req, res) => {
  console.log("request", req.url);
  if (req.url === "/abort") {
    await new Promise<void>((r) => setTimeout(r, 60));
    let text = "";
    req.on("data", (c: Buffer) => { text += c.toString(); });
    req.on("end", () => console.log("end", text));
    setTimeout(() => { console.log("after abort", req.complete); server.close(); }, 60);
    return;
  }
  await new Promise<void>((r) => setTimeout(r, 20));
  let text = "";
  req.on("data", (c: Buffer) => { text += c.toString(); });
  req.on("end", () => res.end("read " + text));
});
server.listen(0, () => {
  const port = (server.address() as any).port;
  const c = net.connect(port);
  let got = "";
  c.on("data", (d: Buffer) => {
    got += d.toString();
    if (got.endsWith("100 Continue\r\n\r\n")) c.write("hello");
    if (got.endsWith("read hello")) {
      console.log("continued");
      c.end();
      const a = net.connect(port);
      a.write("POST /abort HTTP/1.1\r\nHost: x\r\nContent-Length: 10\r\n\r\nhalf");
      setTimeout(() => a.destroy(), 20);
    }
  });
  c.write("POST /x HTTP/1.1\r\nHost: x\r\nExpect: 100-continue\r\nContent-Length: 5\r\n\r\n");
});
