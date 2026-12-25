// getReader, releaseLock and the Response's own readers: who may read a body, and Node's errors for everyone else.
import { createServer } from "node:http";

const server = createServer((req, res) => {
  res.end('{"n":1}');
});

function show(label: string, e: unknown): void {
  console.log(label, (e as Error).name, (e as Error).message);
}

async function attempt(label: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
    console.log(label, "ok");
  } catch (e) {
    show(label, e);
  }
}

async function locked(base: string): Promise<void> {
  const r = await fetch(base);
  const body = r.body!;
  const reader = body.getReader();
  console.log("locked", body.locked, r.bodyUsed);
  try {
    body.getReader();
  } catch (e) {
    show("second reader", e);
  }
  await attempt("text", async () => void (await r.text()));
  await attempt("json", async () => void (await r.json()));
  await attempt("arrayBuffer", async () => void (await r.arrayBuffer()));
  await attempt("bytes", async () => void (await r.bytes()));
  await attempt("body.cancel", async () => await body.cancel());
  console.log("still unused", r.bodyUsed);
  reader.releaseLock();
  reader.releaseLock();
  console.log("released", body.locked, r.bodyUsed);
  await attempt("released read", async () => void (await reader.read()));
  await attempt("released cancel", async () => await reader.cancel());
  await attempt("released closed", async () => void (await reader.closed));
  console.log(await r.text(), r.bodyUsed, body.locked);
  try {
    body.getReader();
  } catch (e) {
    show("reader after text", e);
  }
  await attempt("cancel after text", async () => await body.cancel());
}

async function pendingRelease(base: string): Promise<void> {
  const r = await fetch(base);
  const reader = r.body!.getReader();
  await reader.read();
  const log: string[] = [];
  const closed = reader.closed.then(
    () => log.push("closed resolved"),
    (e: unknown) => log.push("closed: " + (e as Error).message),
  );
  reader.releaseLock();
  await closed;
  console.log(log.join(" | "));
  await attempt("text after a read", async () => void (await r.text()));
  const again = r.body!.getReader();
  console.log("again", (await again.read()).done, again === reader);
}

async function unread(base: string): Promise<void> {
  const r = await fetch(base);
  r.body!.getReader().releaseLock();
  console.log(r.bodyUsed, JSON.stringify(await r.json()), r.bodyUsed);
  const s = await fetch(base);
  await s.json();
  console.log(s.bodyUsed, s.body!.locked);
  const t = await fetch(base);
  const p = t.text();
  await attempt("second text", async () => void (await t.text()));
  console.log(await p);
}

server.listen(0, async () => {
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}/`;
  await locked(base);
  await pendingRelease(base);
  await unread(base);
  server.close();
});
