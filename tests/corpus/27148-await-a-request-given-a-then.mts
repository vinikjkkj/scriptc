// A program's own properties on a ClientRequest, a stored `then` among them: await and a
// direct then() call both reach it, as with any thenable.
import http from "node:http";
type Thenable = http.ClientRequest & { then: Promise<http.IncomingMessage>["then"] };
const server = http.createServer((q, s) => { s.end("hi " + q.url); });
server.listen(0, () => {
  const port = (server.address() as any).port;
  const make = (path: string): Thenable => {
    const req = http.request({ port, path }) as Thenable;
    const p = new Promise<http.IncomingMessage>((resolve, reject) => req.once("response", resolve).once("error", reject));
    (req as any).tag = "t" + path;
    req.then = p.then.bind(p);
    req.end();
    return req;
  };
  (async () => {
    const first = make("/a");
    console.log((first as any).tag, typeof (first as any).nothing);
    const res = await first;
    console.log("awaited", res.statusCode);
    res.resume();
    make("/b").then((other) => {
      console.log("then", other.statusCode);
      other.resume();
      server.close();
    });
  })();
});
