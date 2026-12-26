/* eslint-disable @typescript-eslint/no-explicit-any */
import http from "node:http";
import { Readable } from "node:stream";
async function toBuffer(stream: any): Promise<Buffer> {
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    length += chunk.length;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c.toString();
  res.end(req.url + " got " + String(body.length));
});
server.listen(0, () => {
  const port = (server.address() as any).port;
  const fetch = (path: string, data: string): Promise<string> =>
    new Promise((resolve) => { const r = http.request({ port, path, method: "POST" }, (res) => { void toBuffer(res).then((b) => resolve(b.toString())); }); r.end(data); });
  (async () => {
    console.log(await fetch("/a", "x".repeat(100000)));
    console.log(await fetch("/b", "hello"));
    await new Promise<void>((done) => {
      const q = http.request({ port, path: "/c", method: "POST" }, async (res) => {
        for await (const x of res) { console.log("first", x.toString()); break; }
        done();
      });
      q.end("");
    });
    const r = new Readable({ read() {} });
    r.push("ab"); r.push("cd"); r.push(null);
    console.log((await toBuffer(r)).toString());
    const r2 = new Readable({ read() {} });
    r2.push("ab"); r2.push("cd");
    const any2: any = r2;
    for await (const x of any2) { console.log("r2", x.toString()); break; }
    console.log("r2 destroyed", r2.destroyed);
    server.close();
  })();
});
