// HTTP/2 header fields with CR, LF, control bytes, edge whitespace or a name that is no token: what Node sends, refuses and drops.
import * as http2 from "node:http2";

function show(v: unknown): string {
  return typeof v === "string" ? JSON.stringify(v) : "absent";
}
function refused(e: any): void {
  console.log(e.name, e.code, JSON.stringify(e.message));
}

const api = http2.createServer();
api.on("stream", (stream, headers) => {
  const path = String(headers[":path"]);
  console.log("server got", path, show(headers["x-cr"]), show(headers["x-lf"]), show(headers["x-ctl"]), show(headers["x-del"]), show(headers["x-sp"]), show(headers["x-tab"]), show(headers["x-ok"]));
  if (path === "/refused") {
    try { stream.respond({ "x\na": "v" }); console.log("responded"); } catch (e: any) { refused(e); }
    try { stream.respond({ "x\ra": "v" }); console.log("responded"); } catch (e: any) { refused(e); }
    try { stream.respond({ "x y": "v" }); console.log("responded"); } catch (e: any) { refused(e); }
  }
  stream.respond({ "x-cr": "a\rb", "x-lf": "a\nb", "x-ctl": "a\x01b", "x-del": "a\x7fb", "x-sp": " a ", "x-tab": "a\tb", "x-ok": "plain" });
  stream.end("body");
});

const compat = http2.createServer((req, res) => {
  const url = String(req.url);
  if (url === "/held") return; // left open: the client resets it with an error code
  if (url === "/set-lf") res.setHeader("x-cr", "a\nb");
  if (url === "/set-name") res.setHeader("x\nname", "v");
  res.setHeader("x-ok", "compat");
  res.end("body");
});

function open(client: http2.ClientHttp2Session, path: string): http2.ClientHttp2Stream {
  if (path === "/cr") return client.request({ ":path": path, "x-cr": "a\rb" });
  if (path === "/lf") return client.request({ ":path": path, "x-lf": "a\nb" });
  if (path === "/ctl") return client.request({ ":path": path, "x-ctl": "a\x01b" });
  if (path === "/edge") return client.request({ ":path": path, "x-sp": "a " });
  if (path === "/tab") return client.request({ ":path": path, "x-tab": "a\tb" });
  return client.request({ ":path": path });
}

function ask(port: number, path: string): Promise<void> {
  return new Promise<void>((done) => {
    const client = http2.connect("http://127.0.0.1:" + String(port));
    const stream = open(client, path);
    let body = "";
    stream.on("response", (h) => {
      console.log("response", h[":status"], show(h["x-cr"]), show(h["x-lf"]), show(h["x-ctl"]), show(h["x-del"]), show(h["x-sp"]), show(h["x-tab"]), show(h["x-ok"]));
    });
    stream.on("data", (d: Buffer) => { body += d.toString(); });
    stream.on("error", (e: Error) => { console.log("stream error", e.message); });
    stream.on("close", () => {
      console.log("closed", JSON.stringify(path), stream.rstCode, body);
      client.close();
      done();
    });
    stream.end();
    if (path === "/held") setTimeout(() => { stream.close(2); }, 50);
  });
}

function refusedRequests(port: number): void {
  const client = http2.connect("http://127.0.0.1:" + String(port));
  try { client.request({ ":path": "/never", "x\na": "v" }); console.log("requested"); } catch (e: any) { refused(e); }
  try { client.request({ ":path": "/never", "x\ra": "v" }); console.log("requested"); } catch (e: any) { refused(e); }
  try { client.request({ ":path": "/never", "x y": "v" }); console.log("requested"); } catch (e: any) { refused(e); }
  client.close();
}

async function run(port: number, compatPort: number): Promise<void> {
  refusedRequests(port);
  await ask(port, "/plain");
  await ask(port, "/cr");
  await ask(port, "/lf");
  await ask(port, "/ctl");
  await ask(port, "/edge");
  await ask(port, "/tab");
  await ask(port, "/bad\npath");
  await ask(port, "/refused");
  await ask(compatPort, "/set-lf");
  await ask(compatPort, "/set-name");
  await ask(compatPort, "/held");
  await ask(compatPort, "/after");
  api.close();
  compat.close();
}

api.listen(0, () => {
  compat.listen(0, () => {
    void run((api.address() as any).port, (compat.address() as any).port);
  });
});
