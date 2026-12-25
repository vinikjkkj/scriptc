// body.cancel() and reader.cancel(): pending reads answer done, `closed` resolves first, the body reads as used, and
// the server sees the connection close.
import { createServer } from "node:http";

let serverSaw: (closed: boolean) => void = () => {};
const server = createServer((req, res) => {
  res.writeHead(200);
  res.write("start");
  res.on("close", () => serverSaw(true));
});

function nextClose(): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    serverSaw = resolve;
  });
}

async function byReader(base: string): Promise<void> {
  const closedAtServer = nextClose();
  const r = await fetch(base);
  const reader = r.body!.getReader();
  await reader.read();
  const log: string[] = [];
  const one = reader.read().then((v) => log.push("one " + v.done));
  const two = reader.read().then((v) => log.push("two " + v.done));
  const closed = reader.closed.then(() => log.push("closed"));
  let chain = Promise.resolve();
  for (let i = 0; i < 3; i++) chain = chain.then(() => void log.push("turn " + i));
  const cancelled = reader.cancel("enough").then(() => log.push("cancelled"));
  log.push("sync");
  await Promise.all([one, two, closed, cancelled, chain]);
  console.log(log.join(" | "));
  console.log(r.bodyUsed, r.body!.locked, (await reader.read()).done);
  await reader.cancel();
  console.log("cancel twice; server closed:", await closedAtServer);
}

async function byBody(base: string): Promise<void> {
  const closedAtServer = nextClose();
  const r = await fetch(base);
  await r.body?.cancel(new Error("no thanks"));
  console.log("body.cancel", r.bodyUsed, r.body!.locked);
  try {
    await r.text();
  } catch (e) {
    console.log((e as Error).message);
  }
  const reader = r.body!.getReader();
  console.log("reader after cancel", (await reader.read()).done);
  console.log("server closed:", await closedAtServer);
}

async function unreadBody(base: string): Promise<void> {
  const closedAtServer = nextClose();
  const r = await fetch(base);
  const reader = r.body!.getReader();
  await reader.cancel();
  reader.releaseLock();
  console.log(r.bodyUsed, r.body!.locked, "server closed:", await closedAtServer);
}

server.listen(0, async () => {
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}/`;
  await byReader(base);
  await byBody(base);
  await unreadBody(base);
  server.close();
});
