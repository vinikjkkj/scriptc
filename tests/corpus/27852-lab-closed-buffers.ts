import * as net from "node:net";

function show(label: string, s: any): void {
  console.log(label, s.destroyed, "wlen", s.writableLength, "bufferSize", s.bufferSize, "rlen", s.readableLength, "bytesRead", s.bytesRead);
}

const server = net.createServer((s) => {
  s.on("error", () => {});
  s.on("data", () => {});
  s.write(Buffer.alloc(200000, 98));
});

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
  unread(() => inCallback(() => { server.close(); process.exit(1); }));
});
