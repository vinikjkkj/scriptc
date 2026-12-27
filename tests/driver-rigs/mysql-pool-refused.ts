import * as net from "node:net";
import * as http from "node:http";

const big = Buffer.alloc(8 * 1024 * 1024, 97);

function show(label: string, e: any): void {
  if (e === undefined) console.log(label, "undefined");
  else if (e === null) console.log(label, "null");
  else console.log(label, e.name, e.code, e.syscall, e.message);
}

function write(s: any, label: string, data: Buffer | string): void {
  s.write(data, (e: any) => show(label, e));
}

function watch(s: net.Socket, label: string, done: () => void): void {
  let got = 0;
  s.on("data", (d: Buffer) => {
    got += d.length;
  });
  s.on("end", () => console.log(label, "'end' after", got));
  s.on("error", (e: Error) => show(label + " 'error' after " + got, e));
  s.on("close", (hadError: boolean) => {
    console.log(label, "'close'", hadError, "got", got);
    setTimeout(done, 100);
  });
}

function run(label: string, server: (c: net.Socket) => void, client: (s: net.Socket) => void): Promise<void> {
  return new Promise<void>((done) => {
    const peers: net.Socket[] = [];
    const srv = net.createServer((c) => {
      peers.push(c);
      server(c);
    });
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      const s: net.Socket = net.connect(port, "127.0.0.1", () => client(s));
      watch(s, label, () => {
        for (const c of peers) c.destroy();
        srv.close(() => done());
      });
    });
  });
}

const quiet = (c: net.Socket): void => {
  c.on("error", () => {});
};

// The server closes on the first chunk while the client still has bytes on the way: what each side is told.
function early(how: string, answer: string): (c: net.Socket) => void {
  return (c) => {
    quiet(c);
    c.once("data", () => {
      if (answer !== "") c.write(answer);
      if (how === "destroy") c.destroy();
      else if (how === "later") setTimeout(() => c.destroy(), 100);
      else c.end();
    });
  };
}

function upload(label: string, onRequest: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<void> {
  return new Promise<void>((done) => {
    const srv = http.createServer(onRequest);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      let finished = false;
      const finish = (): void => {
        if (finished) return;
        finished = true;
        setTimeout(() => {
          srv.close();
          done();
        }, 300);
      };
      const req = http.request({ port, host: "127.0.0.1", method: "POST", headers: { "content-length": String(big.length) } }, (res) => {
        let body = "";
        res.on("data", (d: Buffer) => {
          body += d.toString();
        });
        res.on("end", () => {
          console.log(label, "answer", res.statusCode, body);
          finish();
        });
      });
      req.on("error", (e: Error) => {
        show(label + " request 'error'", e);
        finish();
      });
      req.end(big);
    });
  });
}

async function main(): Promise<void> {
  for (const [how, answer] of [["destroy", ""], ["destroy", "no"], ["later", ""], ["later", "no"], ["end", ""], ["end", "no"]] as const) {
    const label = how + (answer === "" ? "" : " answer");
    await run(label, early(how, answer), (s) => {
      write(s, label + " w1", big);
    });
  }
  // the client destroys inside its own 'data' listener, then the server writes: with nothing unread, and with more on the way
  for (const [label, size] of [["client all read", 4], ["client unread", 4 * 1024 * 1024]] as const) {
    await run(label, (c) => {
      quiet(c);
      c.on("data", () => {});
      c.on("end", () => console.log(label, "server 'end'"));
      c.on("error", (e: Error) => show(label + " server 'error'", e));
      c.write(Buffer.alloc(size, 98));
      setTimeout(() => write(c, label + " server w", "late"), 200);
    }, (s) => {
      s.once("data", () => s.destroy());
    });
  }
  await upload("413 and end", (_req, res) => {
    res.writeHead(413);
    res.end("too big");
  });
  await upload("413 close header", (_req, res) => {
    res.writeHead(413, { connection: "close" });
    res.end("too big");
  });
  await upload("413 then destroy in data", (req, res) => {
    req.once("data", () => {
      res.writeHead(413);
      res.end("too big");
      req.destroy();
    });
  });
  await upload("destroy in data", (req, _res) => {
    req.once("data", () => req.socket.destroy());
  });
  console.log("done");
}

main();
