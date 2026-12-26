// writeHead() composes the head; it goes on the wire with the first write(), end() or flushHeaders(), so a client sees no response before that.
import { createServer, get, request } from "node:http";

let released = false;

const server = createServer((req, res) => {
  released = false;
  const url = req.url ?? "/";
  res.writeHead(200, { "X-Case": url });
  if (url === "/destroy") {
    setTimeout(() => res.destroy(), 100);
    return;
  }
  if (url === "/flush") res.flushHeaders();
  if (url === "/write") res.write("one,");
  if (url === "/empty") res.write("");
  setTimeout(() => {
    released = true;
    res.end(url === "/bare" ? undefined : "two");
  }, 150);
});

const paths = ["/end", "/bare", "/flush", "/write", "/empty", "/head", "/destroy"];

function next(i: number): void {
  if (i === paths.length) {
    server.close();
    return;
  }
  const path = paths[i]!;
  const port = (server.address() as { port: number }).port;
  const onResponse = (res: import("node:http").IncomingMessage): void => {
    const early = !released;
    let body = "";
    res.setEncoding("utf8");
    res.on("data", (c: string) => (body += c));
    res.on("end", () => {
      console.log(path, res.statusCode, res.headers["x-case"], res.headers["transfer-encoding"] ?? "-", early ? "before end" : "after end", JSON.stringify(body));
      next(i + 1);
    });
  };
  const onError = (e: Error): void => {
    console.log(path, "error", e.message);
    next(i + 1);
  };
  if (path === "/head") request({ port, path, method: "HEAD" }, onResponse).on("error", onError).end();
  else get({ port, path }, onResponse).on("error", onError);
}

server.listen(0, () => next(0));
