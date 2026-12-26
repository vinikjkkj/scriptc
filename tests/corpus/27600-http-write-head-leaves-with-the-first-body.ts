// writeHead() composes the head; it goes on the wire with the first write() or end(), so a client sees no response before that.
// Every write() leaves at once: the streaming cases only write the next piece after the client has the previous one.
import { createServer, get, request } from "node:http";

let released = false;
let received: () => void = () => {};

const server = createServer((req, res) => {
  released = false;
  const url = req.url ?? "/";
  if (url === "/stream" || url === "/sized") {
    // many small writes, each sent only after the client received the one before
    if (url === "/sized") res.setHeader("Content-Length", "12");
    res.writeHead(200, { "X-Case": url });
    const pieces = ["aaa", "bbb", "ccc"];
    let n = 0;
    const step = (): void => {
      if (n === pieces.length) {
        released = true;
        res.end(url === "/sized" ? "ddd" : undefined);
        return;
      }
      const held = setTimeout(() => console.log(url, "piece", n, "was held back"), 2000);
      received = () => {
        clearTimeout(held);
        received = () => {};
        setTimeout(step, 20);
      };
      res.write(pieces[n++]!);
    };
    step();
    return;
  }
  if (url === "/gone") {
    res.writeHead(200, { "X-Case": url });
    res.on("close", () => {
      res.write("late");
      res.end("later");
      console.log(url, "server saw the client leave");
      received();
    });
    res.write("first");
    return;
  }
  if (url === "/204" || url === "/304") {
    res.writeHead(Number(url.slice(1)), { "X-Case": url });
    setTimeout(() => {
      released = true;
      res.end();
    }, 100);
    return;
  }
  res.writeHead(200, { "X-Case": url });
  if (url === "/destroy") {
    setTimeout(() => res.destroy(), 100);
    return;
  }
  if (url === "/write") res.write("one,");
  if (url === "/empty") res.write("");
  setTimeout(() => {
    released = true;
    res.end(url === "/bare" ? undefined : "two");
  }, 150);
});

const paths = ["/end", "/bare", "/write", "/empty", "/head", "/destroy", "/204", "/304", "/stream", "/sized", "/gone"];

function next(i: number): void {
  if (i === paths.length) {
    server.close();
    return;
  }
  const path = paths[i]!;
  received = () => {};
  const port = (server.address() as { port: number }).port;
  const onResponse = (res: import("node:http").IncomingMessage): void => {
    const early = !released;
    let body = "";
    res.setEncoding("utf8");
    res.on("data", (c: Buffer) => {
      body += c.toString();
      if (path === "/gone") {
        console.log(path, "client got", JSON.stringify(c.toString()), "and leaves");
        received = () => next(i + 1);
        res.destroy();
        return;
      }
      received();
    });
    res.on("end", () => {
      if (path === "/gone") return;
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
