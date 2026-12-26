import { WebSocket, WebSocketServer } from "ws";

// Every case prints only values that do not depend on timing, and the cases run one after another.
function start(options: { perMessageDeflate: boolean }, run: (port: number, server: any, done: () => void) => void): Promise<void> {
  return new Promise((resolve) => {
    const server = new WebSocketServer({ port: 0, perMessageDeflate: options.perMessageDeflate }, () => {
      const a = server.address() as { port: number };
      run(a.port, server, () => server.close(() => resolve()));
    });
  });
}

function url(port: number): string {
  return "ws://127.0.0.1:" + port;
}

function describe(data: any, isBinary: boolean): string {
  const b = data as Buffer;
  let sum = 0;
  for (let i = 0; i < b.length; i++) sum = (sum + b[i]! * ((i % 7) + 1)) % 1000003;
  return (isBinary ? "binary " : "text ") + b.length + " " + sum + (b.length <= 20 && !isBinary ? " " + b.toString() : "");
}

function echo(server: any): void {
  server.on("connection", (c: any) => {
    c.on("message", (m: any, isBinary: boolean) => c.send(m, { binary: isBinary }));
  });
}

async function messages(deflate: boolean): Promise<void> {
  console.log("case messages deflate=" + deflate);
  await start({ perMessageDeflate: deflate }, (port, server, done) => {
    echo(server);
    const ws = new WebSocket(url(port), { perMessageDeflate: deflate } as any);
    const inputs: (string | Buffer)[] = ["hi", "", "\u00e9\u4e2d", Buffer.from([0, 1, 2, 255]), "x".repeat(200), "y".repeat(70000), Buffer.alloc(200000, 7)];
    let got = 0;
    ws.on("open", () => {
      console.log("extensions", ws.extensions.split(";")[0]);
      for (const i of inputs) ws.send(i);
    });
    ws.on("message", (d: any, isBinary: boolean) => {
      console.log("got", describe(d, isBinary));
      if (++got === inputs.length) ws.close(1000, "bye");
    });
    ws.on("close", (code: number, reason: Buffer) => {
      console.log("closed", code, reason.toString());
      done();
    });
  });
}

async function fragments(deflate: boolean): Promise<void> {
  console.log("case fragments deflate=" + deflate);
  await start({ perMessageDeflate: deflate }, (port, server, done) => {
    server.on("connection", (c: any) => {
      c.on("message", (m: any, isBinary: boolean) => {
        console.log("server got", describe(m, isBinary));
        c.send("ab", { fin: false });
        c.send("cd", { fin: false });
        c.send("ef", { fin: true });
      });
    });
    const ws = new WebSocket(url(port), { perMessageDeflate: deflate } as any);
    ws.on("open", () => {
      ws.send("one ", { fin: false });
      ws.ping("mid");
      ws.send("two ", { fin: false });
      ws.send("three", { fin: true });
    });
    ws.on("pong", (d: Buffer) => console.log("pong", d.toString()));
    ws.on("message", (d: any, isBinary: boolean) => {
      console.log("got", describe(d, isBinary));
      ws.close();
    });
    ws.on("close", (code: number) => {
      console.log("closed", code);
      done();
    });
  });
}

async function pingPong(): Promise<void> {
  console.log("case ping pong");
  await start({ perMessageDeflate: false }, (port, server, done) => {
    server.on("connection", (c: any) => {
      c.on("ping", (d: Buffer) => console.log("server ping", d.toString()));
      c.on("pong", (d: Buffer) => {
        console.log("server pong", d.toString());
        c.close(4001, "done");
      });
      c.on("message", () => c.ping("from server"));
    });
    const ws = new WebSocket(url(port));
    ws.on("open", () => ws.ping("from client"));
    ws.on("ping", (d: Buffer) => console.log("client ping", d.toString()));
    ws.on("pong", (d: Buffer) => {
      console.log("client pong", d.toString());
      ws.send("now you");
    });
    ws.on("close", (code: number, reason: Buffer) => {
      console.log("closed", code, reason.toString());
      done();
    });
  });
}

async function closeCodes(): Promise<void> {
  console.log("case close codes");
  await start({ perMessageDeflate: false }, (port, server, done) => {
    const plan: [number | undefined, string][] = [[undefined, ""], [1000, "normal"], [1001, "away"], [3000, "app"], [4999, "\u00e9"]];
    let next = 0;
    server.on("connection", (c: any) => {
      c.on("close", (code: number, reason: Buffer) => {
        console.log("server closed", code, reason.toString());
        step();
      });
    });
    const step = (): void => {
      if (next === plan.length) {
        done();
        return;
      }
      const [code, reason] = plan[next++]!;
      const ws = new WebSocket(url(port));
      ws.on("open", () => {
        if (code === undefined) ws.close();
        else ws.close(code, reason);
        console.log("state", ws.readyState);
      });
    };
    step();
  });
}

async function abrupt(): Promise<void> {
  console.log("case abrupt close");
  await start({ perMessageDeflate: false }, (port, server, done) => {
    let next = 0;
    server.on("connection", (c: any) => {
      c.on("close", (code: number) => {
        console.log("server closed", code);
        if (++next === 1) second();
      });
      c.on("message", (m: any) => {
        if (m.toString() === "kill me") c.terminate();
      });
    });
    const first = new WebSocket(url(port));
    first.on("open", () => first.terminate());
    first.on("close", (code: number) => console.log("client closed", code));
    const second = (): void => {
      const ws = new WebSocket(url(port));
      ws.on("open", () => ws.send("kill me"));
      ws.on("error", (e: Error) => console.log("client error", e.message));
      ws.on("close", (code: number) => {
        console.log("client closed", code, ws.readyState);
        ws.send("late", (e?: Error) => {
          console.log("late send", e ? e.message : "ok");
          done();
        });
      });
    };
  });
}

async function backpressure(): Promise<void> {
  console.log("case backpressure");
  await start({ perMessageDeflate: false }, (port, server, done) => {
    const total = 64;
    const size = 256 * 1024;
    server.on("connection", (c: any) => {
      let got = 0;
      let bytes = 0;
      c.pause();
      setTimeout(() => c.resume(), 50);
      c.on("message", (m: Buffer) => {
        got++;
        bytes += m.length;
        if (got === total) c.send(got + " " + bytes);
      });
    });
    const ws = new WebSocket(url(port));
    let flushed = 0;
    ws.on("open", () => {
      const chunk = Buffer.alloc(size, 1);
      for (let i = 0; i < total; i++) ws.send(chunk, () => flushed++);
      console.log("buffered", ws.bufferedAmount > 0);
    });
    ws.on("message", (d: any) => {
      console.log("server total", d.toString());
      console.log("flushed", flushed, "left", ws.bufferedAmount);
      ws.close();
    });
    ws.on("close", () => done());
  });
}

async function many(): Promise<void> {
  console.log("case many connections");
  await start({ perMessageDeflate: true }, (port, server, done) => {
    echo(server);
    const count = 50;
    let closed = 0;
    let sum = 0;
    for (let i = 0; i < count; i++) {
      const ws = new WebSocket(url(port));
      ws.on("open", () => ws.send(String(i)));
      ws.on("message", (d: any) => {
        sum += Number(d.toString());
        ws.close();
      });
      ws.on("close", () => {
        if (++closed === count) {
          console.log("closed", closed, "sum", sum, "clients", server.clients.size <= count);
          done();
        }
      });
    }
  });
}

async function refused(): Promise<void> {
  console.log("case handshake errors");
  await new Promise<void>((resolve) => {
    const server = new WebSocketServer({ port: 0, verifyClient: () => false }, () => {
      const a = server.address() as { port: number };
      const ws = new WebSocket(url(a.port));
      ws.on("error", (e: Error) => console.log("error", e.message));
      ws.on("close", (code: number) => {
        console.log("closed", code);
        server.close(() => resolve());
      });
    });
  });
}

async function main(): Promise<void> {
  await messages(false);
  await messages(true);
  await fragments(false);
  await fragments(true);
  await pingPong();
  await closeCodes();
  await abrupt();
  await backpressure();
  await many();
  await refused();
  console.log("end");
}

main();
