// What http-proxy-agent does to the request it is handed: rewrite the path to
// an absolute URL, add headers, drop the serialized head, render it again and
// patch the bytes already queued in outputData. The proxy end prints the exact
// bytes, so header order and letter case are part of the answer.
import http from "node:http";
import net from "node:net";

const proxy = net.createServer((sock) => {
  let seen = "";
  sock.on("data", (d: Buffer) => {
    seen += d.toString("latin1");
    if (!seen.includes("END-OF-BODY")) return;
    console.log(JSON.stringify(seen.replace(/127\.0\.0\.1:\d+/g, "HOST").replace(/localhost:\d+/g, "HOST")));
    seen = "";
    sock.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
  });
});

class Rewriting {
  late: boolean;
  constructor(late: boolean) {
    this.late = late;
  }
  addRequest(req: any, options: any): void {
    console.log("sent", req.headersSent, typeof req._header, req.outputData.length, req.finished);
    req._header = null;
    console.log("host", String(req.getHeader("host")).replace(/:\d+$/, ":PORT"), req.getHeader("X-Mixed-Case"));
    req.path = "http://" + req.getHeader("host") + req.path;
    req.setHeader("Proxy-Authorization", "Basic dXNlcjpwYXNz");
    req.setHeader("Proxy-Connection", "close");
    console.log("names", JSON.stringify(req.getRawHeaderNames()));
    const port: number = options.port;
    const connect = () => {
      if (this.late) {
        // the caller has written by now: render the head again and patch it in
        console.log("late", req.headersSent, req.finished, req.writableEnded, req.outputData.length);
        req._header = null;
        req.setHeader("X-Late", "yes");
        req._implicitHeader();
        if (req.outputData.length > 0) {
          const first: string = req.outputData[0].data;
          const end = first.indexOf("\r\n\r\n") + 4;
          req.outputData[0].data = req._header + first.substring(end);
        }
        console.log("after", req.headersSent);
      }
      req.onSocket(net.connect(port, "127.0.0.1"));
    };
    if (this.late) setTimeout(connect, 10);
    else connect();
    console.log("handled", req.headersSent);
  }
}

function untyped(value: any): any {
  return value;
}

function send(port: number, agent: Rewriting, method: string, body: string, chunked: boolean, done: () => void): void {
  const made = http.request(
    {
      host: "127.0.0.1",
      port,
      path: "/p?q=1",
      method,
      headers: { "X-Mixed-Case": "Value", accept: "*/*" },
      agent: agent as any,
    },
    (res: http.IncomingMessage) => {
      let text = "";
      res.on("data", (d: Buffer) => (text += d));
      res.on("end", () => {
        console.log("status", res.statusCode, text);
        done();
      });
    },
  );
  const req: any = untyped(made);
  req.on("finish", () => console.log("finish", method, req.writableEnded));
  if (chunked) {
    req.write("part-one;");
    req.write("part-two;");
    req.end("END-OF-BODY");
  } else {
    req.end(body);
  }
}

proxy.listen(0, () => {
  const port = (proxy.address() as { port: number }).port;
  send(port, new Rewriting(false), "GET", "END-OF-BODY", false, () => {
    send(port, new Rewriting(true), "POST", "whole END-OF-BODY", false, () => {
      send(port, new Rewriting(true), "PUT", "", true, () => {
        send(port, new Rewriting(false), "DELETE", "END-OF-BODY", false, () => proxy.close());
      });
    });
  });
});
