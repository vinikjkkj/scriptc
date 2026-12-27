// write() once the write half has ended: the callback gets the error, then the socket raises 'error' and closes, whether or
// not anybody passed a callback; with no 'error' listener it is the uncaught error. On a plain socket, a TLS socket and the
// socket under an HTTP request.
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as tls from "node:tls";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");

function show(label: string, e: any): void {
  if (e === undefined) console.log(label, "undefined");
  else if (e === null) console.log(label, "null");
  else console.log(label, e.name, e.code, e.message);
}

function writeWith(s: any, label: string, data: string): void {
  console.log(label, "returned", typeof s.write(data, (e: any) => show(label + " callback", e)));
}

function listen(s: net.Socket, label: string, done: () => void): void {
  s.on("error", (e: Error) => show(label + " 'error'", e));
  s.on("close", (hadError: boolean) => {
    console.log(label, "'close'", hadError, s.destroyed);
    setTimeout(done, 50);
  });
}

const act: Record<string, (s: net.Socket) => void> = {
  plain: (s) => {
    s.end();
    s.write("late");
    s.write("later");
  },
  callback: (s) => {
    s.end();
    writeWith(s, "callback w1", "late");
    writeWith(s, "callback w2", "later");
  },
  data: (s) => {
    s.end("bye");
    s.end("again");
  },
};

function run(label: string, secure: boolean, then: (s: net.Socket) => void): Promise<void> {
  return new Promise<void>((done) => {
    const peer = (c: net.Socket): void => {
      c.on("error", () => {});
      c.on("data", () => {});
    };
    const srv: net.Server = secure ? tls.createServer({ key, cert }, peer) : net.createServer(peer);
    srv.listen(0, () => {
      const port = (srv.address() as net.AddressInfo).port;
      const ready = (): void => {
        then(s);
        console.log(label, "destroyed at once", s.destroyed);
      };
      const s: net.Socket = secure ? tls.connect({ port, host: "localhost", ca }, ready) : net.connect(port, "localhost", ready);
      listen(s, label, () => {
        srv.close(() => done());
      });
    });
  });
}

function request(): Promise<void> {
  return new Promise<void>((done) => {
    const srv = http.createServer((req, res) => {
      const s = req.socket;
      s.on("error", (e: Error) => show("http 'error'", e));
      s.on("close", () => {
        console.log("http 'close'", s.destroyed);
        srv.close(() => done());
      });
      res.end("ok", () => {
        s.end();
        writeWith(s, "http", "late");
      });
    });
    srv.listen(0, () => {
      const port = (srv.address() as net.AddressInfo).port;
      http.get({ port, host: "localhost" }, (res) => res.resume()).on("error", () => {});
    });
  });
}

// the last case: nobody listens for 'error'
function uncaught(): void {
  process.on("uncaughtException", (e: any) => {
    show("uncaught", e);
    process.exit(0);
  });
  const srv = net.createServer((c) => c.on("data", () => {}));
  srv.listen(0, () => {
    const s: net.Socket = net.connect((srv.address() as net.AddressInfo).port, "localhost", () => {
      s.end();
      s.write("late");
    });
  });
}

async function main(): Promise<void> {
  for (const secure of [false, true]) {
    for (const how of ["plain", "callback", "data"]) {
      await run((secure ? "tls " : "net ") + how, secure, act[how]!);
    }
  }
  await request();
  uncaught();
}

main();
