// The EventEmitter and writable-stream members of the request an agent is
// handed: listeners, expandos, write callbacks, cork, finish order, abort and
// destroy with an error.
import http from "node:http";
import net from "node:net";

const server = net.createServer((sock) => {
  let seen = "";
  sock.on("data", (d: Buffer) => {
    seen += d.toString("latin1");
    if (!seen.includes("\r\n0\r\n")) return;
    console.log(JSON.stringify(seen.replace(/localhost:\d+/g, "HOST")));
    seen = "";
    sock.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
  });
});

let listening = 0;

class Inspecting {
  addRequest(req: any, options: any): void {
    const a = (x: string) => console.log("custom a", x);
    const b = (x: string) => console.log("custom b", x, this !== undefined);
    req.on("custom", a);
    req.prependListener("custom", b);
    req.once("custom", a);
    console.log("count", req.listenerCount("custom"), req.listeners("custom").length, req.rawListeners("custom").length);
    console.log("emit", req.emit("custom", "1"), req.emit("nothing"), req.listenerCount("custom"));
    req.off("custom", a);
    req.removeListener("custom", b);
    console.log("left", req.listenerCount("custom"), req.eventNames().includes("custom"));
    req.removeAllListeners("custom");
    console.log("max", typeof req.setMaxListeners(20), req.getMaxListeners());

    req.mine = { n: 1 };
    req.mine.n++;
    console.log("expando", req.mine.n, "mine" in req, typeof req.other);
    console.log("own", req.hasOwnProperty("finished"), req.hasOwnProperty("headersSent"));
    console.log("types", typeof req.on, typeof req.setHeader, typeof req._implicitHeader, typeof req.onSocket);
    console.log("state", req.writable, req.destroyed, req.aborted, req.reusedSocket, req.socket, req.res, req.method, req.protocol, req.host);
    console.log("stream", req.writableEnded, req.writableFinished, req.writableCorked, req.writableObjectMode, req.writableNeedDrain, req.closed, req.errored);

    const original = req.end;
    req.end = (chunk: any, done: any) => {
      console.log("wrapped end", chunk);
      return original.call(req, chunk, done);
    };
    req.then = "not a function";
    req.onSocket(net.connect(listening, "127.0.0.1"));
  }
}

class Holding {
  addRequest(req: any): void {
    req.on("abort", () => console.log("abort event", req.aborted, req.destroyed));
  }
}

class Boom extends Error {
  code = "EBOOM";
}

class Ignoring {
  addRequest(): void {}
}

function untyped(value: any): any {
  return value;
}

function send(done: () => void): void {
  const made = http.request({ host: "localhost", method: "POST", agent: new Inspecting() as any }, (res) => {
    res.resume();
    res.on("end", () => {
      console.log("status", res.statusCode);
    });
  });
  const req: any = untyped(made);
  req.on("socket", () => console.log("socket event", typeof req.socket, typeof req.connection));
  req.on("prefinish", () => console.log("prefinish"));
  req.on("error", (e: any) => console.log("send error", e.code));
  req.on("finish", () => console.log("finish", req.writableEnded, req.writableFinished === true || req.writableFinished === false));
  req.on("close", () => {
    console.log("close", req.destroyed, req.closed);
    done();
  });
  req.cork();
  console.log("write", req.write("a", () => console.log("wrote a")));
  req.write("bb", "utf8", () => console.log("wrote bb"));
  req.write(Buffer.from("ccc"));
  req.uncork();
  req.write(Buffer.from("dddd").toString("base64"), "base64", () => console.log("wrote dddd"));
  req.end("e", () => console.log("end callback"));
  console.log("after end", req.finished, req.writableEnded);
  req.write("late", (e: any) => console.log("late write", e.code, e.message));
}

function aborted(done: () => void): void {
  const made = http.request({ host: "localhost", agent: new Holding() as any });
  const req: any = untyped(made);
  req.on("error", (e: any) => console.log("error", e.code, e.message));
  req.on("close", () => {
    console.log("close", req.aborted, req.destroyed);
    done();
  });
  req.abort();
  req.abort();
  console.log("aborted", req.aborted, req.destroyed);
  req.onSocket(net.connect(listening, "127.0.0.1"));
}

function destroyed(done: () => void): void {
  const made = http.request({ host: "localhost", agent: new Ignoring() as any });
  const req: any = untyped(made);
  const boom = new Boom("boom");
  req.on("error", (e: any) => console.log("error", e.message, e.code, req.errored));
  req.on("close", () => {
    console.log("close", req.destroyed);
    done();
  });
  console.log("chained", typeof req.destroy(boom), req.destroyed);
  req.onSocket(net.connect(listening, "127.0.0.1"));
}

server.listen(0, () => {
  listening = (server.address() as { port: number }).port;
  send(() => aborted(() => destroyed(() => server.close())));
});
