// The microtask turn on which read(), closed and cancel() settle, against a counted chain of then()s.
import { createServer } from "node:http";

const server = createServer((req, res) => {
  res.end("hello world");
});

async function turns(label: string, run: () => Promise<void>): Promise<void> {
  const log: string[] = [];
  let chain = Promise.resolve();
  for (let i = 0; i < 4; i++) chain = chain.then(() => void log.push("t" + i));
  const settled = run().then(
    () => void log.push("X"),
    () => void log.push("X rejected"),
  );
  await Promise.all([chain, settled]);
  console.log(label, log.join(","));
}

async function readRejects(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  const log: string[] = [];
  let chain = Promise.resolve();
  for (let i = 0; i < 4; i++) chain = chain.then(() => void log.push("t" + i));
  const settled = reader.read().then(
    () => void log.push("X"),
    () => void log.push("X rejected"),
  );
  await Promise.all([chain, settled]);
  console.log("released read", log.join(","));
}

async function read(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  const log: string[] = [];
  let chain = Promise.resolve();
  for (let i = 0; i < 4; i++) chain = chain.then(() => void log.push("t" + i));
  const settled = reader.read().then((v) => void log.push("X " + v.done));
  await Promise.all([chain, settled]);
  console.log("read", log.join(","));
}

server.listen(0, async () => {
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}/`;
  const r = await fetch(base);
  await new Promise<void>((resolve) => setTimeout(resolve, 100));
  const reader = r.body!.getReader();
  await read(reader);
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  await read(reader);
  await read(reader);
  await turns("closed", () => reader.closed);
  await turns("cancel closed", () => reader.cancel());
  reader.releaseLock();
  await readRejects(reader);
  await turns("released closed", () => reader.closed);
  const s = await fetch(base);
  await new Promise<void>((resolve) => setTimeout(resolve, 100));
  const second = s.body!.getReader();
  await turns("cancel readable", () => second.cancel());
  await read(second);
  const u = await fetch(base);
  await turns("body.cancel", () => u.body!.cancel());
  server.close();
});
