// h2 compat server reading the request body after an await; client reading the response stream late
import * as http2 from "node:http2";
const server = http2.createServer(async (req, res) => {
  await new Promise<void>((r) => setTimeout(r, 20));
  let text = "";
  req.on("data", (d: Buffer) => { text += d.toString(); });
  req.on("end", () => { res.end("got " + text); });
});
server.listen(0, () => {
  const port = (server.address() as any).port;
  const client = http2.connect("http://127.0.0.1:" + String(port));
  const stream = client.request({ ":path": "/", ":method": "POST" });
  stream.on("response", async () => {
    await new Promise<void>((r) => setTimeout(r, 20));
    stream.on("data", (d: Buffer) => console.log("client", d.toString()));
    stream.on("end", () => { console.log("client end"); client.close(); server.close(); });
  });
  stream.end("hello");
});
