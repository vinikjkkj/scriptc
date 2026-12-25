// zapo's readBoundedText shape: read a fetch body chunk by chunk, and past a size cap cancel the reader and throw.
// The cancel must reach the network: the server sees its response close unfinished.
import { createServer } from "node:http";

const decoder = new TextDecoder();
let limit = 1000;

let serverSaw: (closed: boolean) => void = () => {};
const server = createServer((req, res) => {
  res.writeHead(200);
  if (req.url === "/small") {
    res.end("within the cap");
    return;
  }
  res.write("x".repeat(4000));
  res.on("close", () => serverSaw(true));
});

function concat(chunks: Uint8Array[]): Uint8Array {
  let length = 0;
  for (const chunk of chunks) length += chunk.byteLength;
  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

async function readBoundedText(body: ReadableStream<Uint8Array> | null): Promise<string> {
  if (!body) {
    return "";
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return decoder.decode(concat(chunks));
    }
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new Error(`stream exceeded max bytes limit (${limit})`);
    }
    chunks.push(value);
  }
}

class Client {
  private readonly fetchImpl: typeof fetch | undefined;
  constructor(fetchImpl?: typeof fetch) {
    this.fetchImpl = fetchImpl;
  }
  async get(url: string): Promise<{ status: number; text: string }> {
    const response = await (this.fetchImpl ?? fetch)(url, { redirect: "manual" });
    return { status: response.status, text: await readBoundedText(response.body) };
  }
}

server.listen(0, async () => {
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}`;
  const client = new Client();
  const small = await client.get(base + "/small");
  console.log(small.status, small.text);
  const closed = new Promise<boolean>((resolve) => {
    serverSaw = resolve;
  });
  try {
    await client.get(base + "/big");
    console.log("not reached");
  } catch (e) {
    console.log((e as Error).message);
  }
  console.log("server saw the close:", await closed);
  server.close();
});
