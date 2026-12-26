// A `then` stored on a request created through a module chosen at run time is what await calls.
import * as http from "node:http";
import * as https from "node:https";
type T = http.ClientRequest & { then: Promise<http.IncomingMessage>["then"] };
function req(url: string | URL): T {
  const href = typeof url === "string" ? url : url.href;
  const r = (href.startsWith("https:") ? https : http).request(url) as T;
  const promise = new Promise<http.IncomingMessage>((resolve, reject) => {
    r.once("response", resolve).once("error", reject).end();
  });
  r.then = promise.then.bind(promise);
  console.log("then stored");
  return r;
}
const server = http.createServer((q, r) => r.end("x"));
server.listen(0, async () => {
  const a = await req("http://127.0.0.1:" + String((server.address() as any).port) + "/a"); // eslint-disable-line @typescript-eslint/no-explicit-any
  console.log("status", a.statusCode);
  server.close();
});
