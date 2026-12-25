// The default reader over a body that arrives in pieces: reads answer as data lands (the server waits for the client
// before it sends the next piece), several pending reads answer in call order, and after the end every read is done.
// Chunk boundaries are the transport's, so only concatenations are printed.
import { createServer, type ServerResponse } from "node:http";

let held: ServerResponse | null = null;
const server = createServer((req, res) => {
  res.writeHead(200);
  res.write(req.url === "/many" ? "alpha " : "first ");
  held = res;
});

const decoder = new TextDecoder();

function more(text: string, last: boolean): void {
  if (held === null) return;
  if (last) held.end(text);
  else held.write(text);
}

async function stepwise(base: string): Promise<void> {
  const response = await fetch(base + "/step");
  const body = response.body;
  if (body === null) return;
  const reader = body.getReader();
  let seen = "";
  const until = async (word: string): Promise<void> => {
    while (!seen.includes(word)) {
      const part = await reader.read();
      if (part.done) break;
      seen += decoder.decode(part.value);
    }
  };
  await until("first ");
  console.log("got", seen, response.bodyUsed);
  more("second ", false);
  await until("second ");
  console.log("got", seen);
  more("third", true);
  await until("third");
  console.log("got", seen);
  const end = await reader.read();
  console.log("end", end.done, end.value === undefined);
  const after = await reader.read();
  console.log("after", after.done, after.value === undefined);
  await reader.closed;
  console.log("closed");
}

async function queued(base: string): Promise<void> {
  const response = await fetch(base + "/many");
  const body = response.body!;
  const reader = body.getReader();
  const order: number[] = [];
  const parts: string[] = [];
  const reads = [0, 1, 2, 3].map(async (i) => {
    const { done, value } = await reader.read();
    order.push(i);
    if (!done && value !== undefined) parts.push(decoder.decode(value));
    if (i === 0) more("beta", true);
  });
  await Promise.all(reads);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(decoder.decode(value));
  }
  console.log("order", order.join(","));
  console.log("all", parts.join(""));
}

server.listen(0, async () => {
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}`;
  await stepwise(base);
  await queued(base);
  server.close();
});
