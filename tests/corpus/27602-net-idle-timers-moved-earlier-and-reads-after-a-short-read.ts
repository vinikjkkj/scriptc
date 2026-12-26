// Socket idle timers whose deadline moves EARLIER while a later one is being waited for, and what a socket still delivers
// after a read that did not fill the buffer: the rest of a stream, its end, and a close with bytes left unread.
import { createServer, connect, Socket } from "node:net";

const guard = setTimeout(() => {
  console.log("a wakeup was lost");
  process.exit(1);
}, 8000);

const server = createServer((s: Socket) => {
  s.on("error", () => {});
  s.on("data", (d: Buffer) => {
    const cmd = d.toString();
    if (cmd === "small") s.end("abc");
    else if (cmd === "large") s.end("x".repeat(200000));
    else if (cmd === "pieces") {
      for (let i = 0; i < 20; i++) s.write("p" + i + ";");
      s.end();
    } else if (cmd === "later") {
      s.write("first");
      setTimeout(() => s.end("second"), 100);
    } else if (cmd === "unread") {
      s.write("one");
      setTimeout(() => s.write("two"), 50);
      s.on("close", () => {
        console.log("server side of the unread socket closed");
        done();
      });
    }
  });
});

let port = 0;

function stream(cmd: string, next: () => void): void {
  const c = connect(port, "127.0.0.1", () => c.write(cmd));
  let got = "";
  c.on("data", (d: Buffer) => (got += d.toString()));
  c.on("end", () => console.log(cmd, "end", got.length, got.slice(0, 12)));
  c.on("close", () => {
    console.log(cmd, "close");
    next();
  });
}

function unread(): void {
  const c = connect(port, "127.0.0.1", () => c.write("unread"));
  c.on("data", (d: Buffer) => {
    console.log("unread got", d.toString());
    c.pause();
    setTimeout(() => c.destroy(), 150);
  });
}

function done(): void {
  clearTimeout(guard);
  server.close();
}

function timers(next: () => void): void {
  let open = 0;
  const start = Date.now();
  const sockets: Socket[] = [];
  const names = ["slow", "quick", "moved"];
  const connected = (): void => {
    if (++open < names.length) return;
    sockets[0]!.setTimeout(3000);
    sockets[2]!.setTimeout(2500);
    setTimeout(() => {
      sockets[1]!.setTimeout(200); // earlier than the deadline being waited for
      sockets[2]!.setTimeout(400); // the same socket's own deadline moves earlier
    }, 50);
  };
  names.forEach((name, i) => {
    const c = connect(port, "127.0.0.1", connected);
    sockets.push(c);
    c.on("timeout", () => {
      const ms = Date.now() - start;
      console.log(name, "timed out", i === 0 ? ms >= 2900 && ms < 6000 : ms < 2000);
      c.destroy();
      if (i === 0) next();
    });
  });
}

server.listen(0, "127.0.0.1", () => {
  port = (server.address() as { port: number }).port;
  timers(() => stream("small", () => stream("large", () => stream("pieces", () => stream("later", unread)))));
});
