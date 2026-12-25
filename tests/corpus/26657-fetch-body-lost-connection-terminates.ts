// A connection lost inside the body errors the stream with TypeError "terminated": the same object for every read,
// with undici's SocketError as its cause.
import { createServer, type ServerResponse } from "node:http";

let held: ServerResponse | null = null;
const server = createServer((req, res) => {
  res.writeHead(200, { "content-length": "100" });
  res.write("partial");
  held = res;
});

async function failing(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    console.log("resolved");
    return null;
  } catch (e) {
    return e;
  }
}

async function byReader(base: string): Promise<void> {
  const r = await fetch(base);
  const reader = r.body!.getReader();
  const first = await reader.read();
  console.log(first.done, first.value?.byteLength);
  const pending = failing(() => reader.read());
  held?.destroy();
  const a = await pending;
  const b = await failing(() => reader.read());
  const c = await failing(() => reader.closed);
  const d = await failing(() => reader.cancel());
  console.log((a as Error).name, (a as Error).message, a === b, a === c, a === d);
  const cause = (a as Error).cause as Error;
  console.log(cause.name, cause.message);
}

async function byText(base: string): Promise<void> {
  const r = await fetch(base);
  const text = failing(() => r.text());
  held?.destroy();
  const e = await text;
  console.log((e as Error).name, (e as Error).message);
}

server.listen(0, async () => {
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}/`;
  await byReader(base);
  await byText(base);
  server.close();
});
