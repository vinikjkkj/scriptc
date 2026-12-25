// An abort in the middle of the body, and after the whole body has arrived unread: the pending read, `closed` and every
// later read reject with the AbortError, and the server sees the connection close.
import { createServer } from "node:http";

let serverSaw: () => void = () => {};
const server = createServer((req, res) => {
  res.writeHead(200);
  if (req.url === "/all") {
    res.end("everything");
    return;
  }
  res.write("part");
  res.on("close", () => serverSaw());
});

function name(e: unknown): string {
  return (e as Error).name;
}

async function midBody(base: string): Promise<void> {
  const controller = new AbortController();
  const closedAtServer = new Promise<void>((resolve) => {
    serverSaw = resolve;
  });
  const response = await fetch(base + "/hang", { signal: controller.signal });
  const reader = response.body!.getReader();
  const first = await reader.read();
  console.log("first", first.done, first.value?.byteLength);
  const log: string[] = [];
  const pending = reader.read().then(
    () => log.push("resolved"),
    (e: unknown) => log.push("read " + name(e)),
  );
  const closed = reader.closed.then(
    () => log.push("closed resolved"),
    (e: unknown) => log.push("closed " + name(e)),
  );
  let chain = Promise.resolve();
  for (let i = 0; i < 3; i++) chain = chain.then(() => void log.push("turn " + i));
  controller.abort();
  log.push("aborted");
  await Promise.all([pending, closed, chain]);
  console.log(log.join(" | "));
  let a: unknown = null;
  let b: unknown = null;
  try {
    await reader.read();
  } catch (e) {
    a = e;
  }
  try {
    await reader.read();
  } catch (e) {
    b = e;
  }
  console.log("same error", a === b, a === controller.signal.reason, name(a), (a as Error).message);
  try {
    await reader.cancel();
  } catch (e) {
    console.log("cancel", e === a);
  }
  try {
    await response.text();
  } catch (e) {
    console.log("text", name(e), (e as Error).message);
  }
  await closedAtServer;
  console.log("server saw the close");
}

async function arrivedUnread(base: string, how: string): Promise<void> {
  const controller = new AbortController();
  const response = await fetch(base + "/all", { signal: controller.signal });
  await new Promise<void>((resolve) => setTimeout(resolve, 100));
  controller.abort();
  try {
    if (how === "read") await response.body!.getReader().read();
    else await response.text();
    console.log(how, "resolved");
  } catch (e) {
    console.log(how, name(e), (e as Error).message);
  }
}

async function afterEnd(base: string): Promise<void> {
  const controller = new AbortController();
  const response = await fetch(base + "/all", { signal: controller.signal });
  const reader = response.body!.getReader();
  while (!(await reader.read()).done);
  controller.abort();
  console.log("after the end", (await reader.read()).done);
  await reader.closed;
  console.log("still closed");
}

server.listen(0, async () => {
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}`;
  await midBody(base);
  await arrivedUnread(base, "read");
  await arrivedUnread(base, "text");
  await afterEnd(base);
  server.close();
});
