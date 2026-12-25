// A large body read slowly: the connection is paused while nobody reads and resumed after, every byte arrives in
// order, text()/bytes() take over a paused body, and an unread flood is cut off by cancel.
import { createServer } from "node:http";

const TOTAL = 16 * 1024 * 1024;
const BLOCK = 64 * 1024;
let serverSaw: () => void = () => {};

const server = createServer((req, res) => {
  res.writeHead(200);
  res.on("close", () => serverSaw());
  for (let at = 0; at < TOTAL; at += BLOCK) res.write(new Uint8Array(BLOCK).fill((at / BLOCK) % 251));
  if (req.url !== "/endless") res.end();
});

function pause(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function slow(base: string, accessFirst: boolean): Promise<void> {
  const r = await fetch(base);
  const early = accessFirst ? r.body : null;
  await pause(400);
  console.log("accessed early:", early !== null);
  const reader = r.body!.getReader();
  let total = 0;
  let inOrder = true;
  let paused = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    for (let i = 0; i < value.byteLength; i += 4093) {
      if (value[i] !== Math.floor((total + i) / BLOCK) % 251) inOrder = false;
    }
    total += value.byteLength;
    if (!paused && total > TOTAL / 4) {
      paused = true;
      await pause(400);
      console.log("resumed after a pause in the middle");
    }
  }
  console.log("read", total, inOrder);
}

async function whole(base: string): Promise<void> {
  const r = await fetch(base);
  const body = r.body;
  await pause(200);
  const all = await r.bytes();
  console.log("bytes after stalling", all.byteLength, body !== null);
}

async function cut(base: string): Promise<void> {
  const closed = new Promise<void>((resolve) => {
    serverSaw = resolve;
  });
  const r = await fetch(base + "endless");
  const reader = r.body!.getReader();
  await reader.read();
  await pause(200);
  await reader.cancel();
  await closed;
  console.log("cancelled a flood, the server saw the close");
}

server.listen(0, async () => {
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}/`;
  await slow(base, false);
  await slow(base, true);
  await whole(base);
  await cut(base);
  server.close();
});
