// A chunk of a fetch response body is a Uint8Array and not a Buffer: from the default reader, and after a trip through an
// untyped value and back.
import { createServer } from "node:http";

function ask(label: string, value: unknown): void {
  const bytes = value as Uint8Array;
  console.log(label, Buffer.isBuffer(value), Buffer.isBuffer(bytes), value instanceof Uint8Array);
}

const server = createServer((_req, res) => {
  res.end("hello");
});

server.listen(0, "127.0.0.1", () => {
  void (async () => {
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const response = await fetch("http://127.0.0.1:" + port + "/");
    const body = response.body;
    if (body !== null) {
      const reader = body.getReader();
      const part = await reader.read();
      if (part.value !== undefined) {
        console.log("direct", Buffer.isBuffer(part.value), part.value.length);
        ask("reader", part.value);
      }
      await reader.cancel();
    }
    server.close();
  })();
});
