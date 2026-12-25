// `response.body`: null for HEAD and the null-body statuses, a stream (the same object on every read) everywhere else.
import { createServer } from "node:http";

const server = createServer((req, res) => {
  const code = Number(String(req.url).slice(1));
  if (code === 200) {
    res.writeHead(200, { "content-length": "0" });
    res.end();
    return;
  }
  if (code === 302) res.writeHead(code, { location: "/200" });
  else res.writeHead(code === 201 ? 201 : code);
  if (code === 201 || code === 302) res.end("made");
  else res.end();
});

async function one(base: string, path: string, method: string): Promise<void> {
  const r = await fetch(base + path, { method, redirect: "manual" });
  const body = r.body;
  console.log(method, path, r.status, body === null, r.bodyUsed);
  if (body === null) {
    console.log(" text", JSON.stringify(await r.text()), r.bodyUsed);
    console.log(" text", JSON.stringify(await r.text()), r.bodyUsed);
    return;
  }
  console.log(" same", r.body === body, body.locked);
  console.log(" text", JSON.stringify(await r.text()), r.bodyUsed, body.locked);
  try {
    await r.text();
  } catch (e) {
    console.log(" again", (e as Error).name, (e as Error).message);
  }
}

server.listen(0, async () => {
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}`;
  await one(base, "/204", "GET");
  await one(base, "/205", "GET");
  await one(base, "/304", "GET");
  await one(base, "/201", "GET");
  await one(base, "/201", "HEAD");
  await one(base, "/200", "GET");
  await one(base, "/302", "GET");
  server.close();
});
