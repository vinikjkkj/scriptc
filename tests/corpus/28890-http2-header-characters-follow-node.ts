// HTTP/2 header fields with CR, LF, control bytes, edge whitespace or a name that is no token: what Node sends, refuses and drops.
import * as http2 from "node:http2";

const names = ["x\na", "x\ra", "x\0a", "x y"];

const api = http2.createServer();
api.on("stream", (stream, headers) => {
  const path = String(headers[":path"]);
  console.log("server got", path, JSON.stringify([headers["x-cr"], headers["x-lf"], headers["x-ctl"], headers["x-del"], headers["x-sp"], headers["x-tab"], headers["x-ok"]]));
  if (path === "/refused") {
    for (const name of names) {
      try {
        stream.respond({ [name]: "v" });
        console.log("responded", JSON.stringify(name));
      } catch (e: any) {
        console.log(e.name, e.code, JSON.stringify(e.message));
      }
    }
  }
  stream.respond({ "x-cr": "a\rb", "x-lf": "a\nb", "x-ctl": "a\x01b", "x-del": "a\x7fb", "x-sp": " a ", "x-tab": "a\tb", "x-ok": "plain" });
  stream.end("body");
});

const compat = http2.createServer((req, res) => {
  const url = String(req.url);
  if (url === "/set-lf") res.setHeader("x-cr", "a\nb");
  if (url === "/set-name") res.setHeader("x\nname", "v");
  res.setHeader("x-ok", "compat");
  res.end("body");
});

function ask(port: number, path: string, extra: string, value: string): Promise<void> {
  return new Promise((done) => {
    const client = http2.connect("http://127.0.0.1:" + String(port));
    const stream = extra === "" ? client.request({ ":path": path }) : client.request({ ":path": path, [extra]: value });
    let body = "";
    stream.on("response", (h) => {
      console.log("response", h[":status"], JSON.stringify([h["x-cr"], h["x-lf"], h["x-ctl"], h["x-del"], h["x-sp"], h["x-tab"], h["x-ok"]]));
    });
    stream.on("data", (d: Buffer) => { body += d.toString(); });
    stream.on("error", (e: Error) => { console.log("stream error", e.message); });
    stream.on("close", () => {
      console.log("closed", path, stream.rstCode, body);
      client.close();
      done();
    });
    stream.end();
  });
}

function refusedRequests(port: number): void {
  const client = http2.connect("http://127.0.0.1:" + String(port));
  for (const name of names) {
    try {
      client.request({ ":path": "/never", [name]: "v" });
      console.log("requested", JSON.stringify(name));
    } catch (e: any) {
      console.log(e.name, e.code, JSON.stringify(e.message));
    }
  }
  client.close();
}

async function run(port: number, compatPort: number): Promise<void> {
  refusedRequests(port);
  await ask(port, "/plain", "x-ok", "plain");
  await ask(port, "/cr", "x-cr", "a\rb");
  await ask(port, "/lf", "x-lf", "a\nb");
  await ask(port, "/ctl", "x-ctl", "a\x01b");
  await ask(port, "/edge", "x-sp", "a ");
  await ask(port, "/tab", "x-tab", "a\tb");
  await ask(port, "/bad\npath", "", "");
  await ask(port, "/refused", "", "");
  await ask(compatPort, "/set-lf", "", "");
  await ask(compatPort, "/set-name", "", "");
  api.close();
  compat.close();
}

api.listen(0, () => {
  compat.listen(0, () => {
    void run((api.address() as any).port, (compat.address() as any).port);
  });
});
