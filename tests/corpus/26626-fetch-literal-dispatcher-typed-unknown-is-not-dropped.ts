// A `dispatcher: unknown` written in an init literal reaches the dispatcher; no connection arrives at the server directly.
// (This exact spelling used to be dropped at compile time, which dialled direct past the proxy.)
import { createServer } from "node:http";

interface Handler {
  onConnect(abort: unknown): unknown;
  onHeaders(status: number, headers: readonly unknown[], resume: unknown, statusText: unknown): unknown;
  onData(chunk: unknown): unknown;
  onComplete(trailers: unknown): unknown;
}
interface Proxy1 {
  dispatch(...args: readonly unknown[]): unknown;
}

let connections = 0;
const proxy: Proxy1 = {
  dispatch: (...args: readonly unknown[]): unknown => {
    const h = args[1] as unknown as Handler;
    h.onConnect((): void => {});
    h.onHeaders(200, ["content-type", "text/plain"], null, "OK");
    h.onData(Buffer.from("through the proxy"));
    h.onComplete([]);
    return true;
  },
};

async function get(url: string, dispatcher: unknown): Promise<string> {
  const init = { method: "GET", dispatcher } as RequestInit;
  const r = await fetch(url, init);
  return `${r.status} ${await r.text()}`;
}

const server = createServer((req, res) => {
  res.end("direct");
});
server.on("connection", () => {
  connections++;
});
server.listen(0, async () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  console.log(await get(`http://127.0.0.1:${port}/`, proxy));
  console.log("direct connections", connections);
  server.close();
});
