// Every header member of the request an agent is handed: before the head is
// rendered they edit it, afterwards the writing ones throw.
import http from "node:http";
import net from "node:net";

const server = net.createServer((sock) => {
  let seen = "";
  sock.on("data", (d: Buffer) => {
    seen += d.toString("latin1");
    if (!seen.includes("\r\n0\r\n")) return;
    console.log(JSON.stringify(seen));
    seen = "";
    sock.end("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
  });
});

function attempt(label: string, f: () => unknown): void {
  try {
    console.log(label, JSON.stringify(f()));
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    console.log(label, "threw", err.code, err.message);
  }
}

let listening = 0;

class Probing {
  addRequest(req: any, options: any): void {
    attempt("getHeader host", () => req.getHeader("HOST"));
    attempt("getHeader none", () => req.getHeader("nope") === undefined);
    attempt("getHeader number", () => req.getHeader(5));
    attempt("hasHeader", () => [req.hasHeader("X-One"), req.hasHeader("x-two")]);
    attempt("names", () => req.getHeaderNames());
    attempt("raw names", () => req.getRawHeaderNames());
    attempt("headers", () => req.getHeaders());
    attempt("set number", () => {
      req.setHeader("X-Num", 42);
      return req.getHeader("x-num");
    });
    attempt("set list", () => {
      req.setHeader("X-List", ["a", "b"]);
      req.setHeader("Cookie", ["c=1", "d=2"]);
      return req.getHeader("x-list");
    });
    attempt("append", () => {
      req.appendHeader("X-One", "again");
      req.appendHeader("X-New", "first");
      req.appendHeader("X-New", ["second", "third"]);
      return [req.getHeader("x-one"), req.getHeader("x-new")];
    });
    attempt("set map", () => {
      req.setHeaders(new Map([["X-Map", "m"]]));
      return req.getHeader("x-map");
    });
    attempt("remove", () => {
      req.removeHeader("x-num");
      req.removeHeader("Connection");
      return req.hasHeader("x-num");
    });
    attempt("bad name", () => req.setHeader("bad name", "v"));
    attempt("bad value", () => req.setHeader("x-bad", "a\nb"));
    attempt("no value", () => req.setHeader("x-bad", undefined));
    attempt("bad path", () => {
      req.path = "/a b";
      return 1;
    });
    attempt("getter write", () => {
      req.headersSent = true;
      return 1;
    });
    attempt("rendered", () => req._renderHeaders());
    req.method = "PATCH";
    req.path = "/changed";
    attempt("implicit", () => {
      req._implicitHeader();
      return [req.headersSent, req._header.split("\r\n")];
    });
    attempt("set after", () => req.setHeader("x-after", "1"));
    attempt("remove after", () => req.removeHeader("x-one"));
    attempt("append after", () => req.appendHeader("x-one", "1"));
    attempt("implicit after", () => req._implicitHeader());
    attempt("render after", () => req._renderHeaders());
    attempt("still reads", () => [req.method, req.path, req.getHeader("x-one"), req.chunkedEncoding, req.shouldKeepAlive]);
    req.onSocket(net.connect(listening, "127.0.0.1"));
  }
}

server.listen(0, () => {
  listening = (server.address() as { port: number }).port;
  const req = http.request(
    { host: "example.test", port: 80, method: "POST", headers: { "X-One": "1" }, agent: new Probing() as any },
    (res) => {
      res.resume();
      res.on("end", () => {
        console.log("status", res.statusCode);
        server.close();
      });
    },
  );
  req.end("abc");
});
