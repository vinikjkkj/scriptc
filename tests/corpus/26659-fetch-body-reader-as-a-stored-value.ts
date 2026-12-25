// The stream and the reader as ordinary values: in a class field, a record, an array, a union, across closures.
import { createServer } from "node:http";

const server = createServer((req, res) => {
  res.end("payload " + req.url);
});

class Collector {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private text = "";
  constructor(body: ReadableStream<Uint8Array>) {
    this.reader = body.getReader();
  }
  async drain(): Promise<string> {
    const decoder = new TextDecoder();
    for (;;) {
      const step = await this.reader.read();
      if (step.done) return this.text;
      this.text += decoder.decode(step.value);
    }
  }
}

server.listen(0, async () => {
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}/`;
  const bodies: ReadableStream<Uint8Array>[] = [];
  for (const path of ["a", "b", "c"]) {
    const r = await fetch(base + path);
    if (r.body) bodies.push(r.body);
  }
  for (const body of bodies) console.log(await new Collector(body).drain(), body.locked);
  const r = await fetch(base + "d");
  const holder: { stream: ReadableStream<Uint8Array> | null; used: () => boolean } = {
    stream: r.body,
    used: () => r.bodyUsed,
  };
  const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
  if (holder.stream) readers.push(holder.stream.getReader());
  for (const reader of readers) {
    console.log(reader === readers[0], reader !== readers[0]);
    console.log(holder.used());
    const first = await reader.read();
    console.log(holder.used(), first.done ? 0 : first.value.byteLength);
  }
  server.close();
});
