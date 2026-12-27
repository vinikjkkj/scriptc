// A closed socket gives back its buffers: writableLength reads 0 in 'close' as in Node, with bytes that were never sent,
// with received bytes nobody read, and when a write callback destroys the socket.
import * as net from "node:net";

function show(label: string, s: any): void {
  console.log(label, s.destroyed, "writableLength", s.writableLength, "bufferSize", s.bufferSize, "readableLength", s.readableLength);
}

const server = net.createServer((s) => {
  s.on("error", () => {});
  s.on("data", () => {});
  s.write(Buffer.alloc(200000, 98));
});

const held: net.Socket[] = [];

const quiet = net.createServer((s) => {
  s.on("error", () => {});
  s.pause();
  held.push(s);
});

function unsent(next: () => void): void {
  const c: any = net.connect((quiet.address() as any).port, "127.0.0.1", () => {
    for (let i = 0; i < 4; i++) c.write(Buffer.alloc(1 << 22, 97));
    setTimeout(() => {
      c.destroy();
      console.log("unsent destroyed", c.destroyed, "bufferSize", c.bufferSize);
    }, 50);
    c.on("close", () => {
      show("unsent close", c);
      setTimeout(() => {
        show("unsent later", c);
        quiet.close();
        for (const s of held) s.destroy();
        next();
      }, 10);
    });
  });
}

function unread(next: () => void): void {
  const c = net.connect((server.address() as any).port, "127.0.0.1", () => {
    c.pause();
    setTimeout(() => {
      show("unread before", c);
      c.destroy();
      show("unread destroyed", c);
    }, 100);
  });
  c.on("close", () => {
    show("unread close", c);
    const got = c.read();
    console.log("unread read after close", got === null ? "null" : "data");
    next();
  });
}

function inCallback(next: () => void): void {
  const c: any = net.connect((server.address() as any).port, "127.0.0.1", () => {
    c.write("first", () => {
      show("callback before", c);
      c.destroy();
      show("callback destroyed", c);
    });
    c.write("second");
    c.on("close", () => {
      show("callback close", c);
      next();
    });
  });
}

server.listen(0, () => {
  quiet.listen(0, () => {
    unsent(() => unread(() => inCallback(() => server.close())));
  });
});
