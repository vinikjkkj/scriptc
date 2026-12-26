// A function, an object and the request itself stored on the request an agent
// is handed stay readable and callable after 'close', after an error and after
// destroy(), and the listeners the program added still run.
import http from "node:http";
import net from "node:net";

const server = net.createServer((sock) => {
  sock.on("data", () => sock.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"));
});

let listening = 0;

class Connecting {
  addRequest(req: any): void {
    req.onSocket(net.connect(listening, "127.0.0.1"));
  }
}

class Failing {
  addRequest(req: any): void {
    req.onSocket(null, new Error("no socket"));
  }
}

class Idle {
  addRequest(): void {}
}

function untyped(value: any): any {
  return value;
}

function store(req: any, label: string): void {
  let calls = 0;
  req.onDone = (): string => {
    calls++;
    return `${label} call ${calls} ${String(req.method)} ${String(req.path)}`;
  };
  req.box = { label };
  req.box.owner = req;
  req.self = req;
  req.on("custom", () => console.log(label, "custom listener", req.self.box.label, req.destroyed));
}

function read(req: any, label: string): void {
  console.log(label, req.onDone(), req.box.label, req.box.owner.self.method, req.self.self.path);
  console.log(label, "emit", req.emit("custom"), req.listenerCount("custom"), req.constructor.name);
}

function run(label: string, agent: any, finish: (req: any) => void, done: () => void): void {
  const made = http.request({ host: "localhost", path: "/" + label, agent });
  const req: any = untyped(made);
  store(req, label);
  req.on("error", (e: any) => console.log(label, "error", e.message));
  req.on("response", (res: any) => res.resume());
  req.on("close", () => {
    read(req, label + " closing");
    setTimeout(() => {
      read(req, label + " closed");
      done();
    }, 10);
  });
  finish(req);
}

server.listen(0, () => {
  listening = (server.address() as { port: number }).port;
  run("answered", new Connecting() as any, (req) => req.end(), () =>
    run("failed", new Failing() as any, (req) => req.end(), () => {
      run(
        "destroyed",
        new Idle() as any,
        (req) => {
          req.destroy();
          read(req, "destroyed now");
          req.onSocket(null);
        },
        () => server.close(),
      );
    }),
  );
});
