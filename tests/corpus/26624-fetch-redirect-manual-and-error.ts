// fetch's `redirect` option against a local server: "follow", "manual" (the 3xx itself) and "error" (TypeError "fetch failed").
import { createServer } from "node:http";

const server = createServer((req, res) => {
  const code = Number(String(req.url).slice(1));
  if (code === 200) {
    res.end("ok");
    return;
  }
  if (req.url === "/302") res.writeHead(code, { location: "/200" });
  else res.writeHead(code);
  res.end("moved");
});

async function one(base: string, path: string, mode: "follow" | "manual" | "error"): Promise<void> {
  try {
    const r = await fetch(base + path, { redirect: mode });
    console.log(path, mode, r.status, r.ok, r.redirected, r.url.slice(base.length), r.headers.get("location"), await r.text());
  } catch (e) {
    console.log(path, mode, (e as Error).name, (e as Error).message);
  }
}

server.listen(0, async () => {
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}`;
  await one(base, "/302", "manual");
  await one(base, "/302", "error");
  await one(base, "/301", "error");
  await one(base, "/301", "manual");
  await one(base, "/302", "follow");
  await one(base, "/200", "error");
  await one(base, "/302", "bogus" as "follow");
  const posted = await fetch(base + "/302", { method: "POST", body: "x", redirect: "manual" });
  console.log(posted.status, await posted.text());
  server.close();
});
