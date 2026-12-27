import * as net from "node:net";

function show(label: string, s: any): void {
  console.log(label, "destroyed", s.destroyed, "bytesWritten", s.bytesWritten, "writableLength", s.writableLength, "bufferSize", s.bufferSize, "readableLength", s.readableLength, "bytesRead", s.bytesRead);
}

const server = net.createServer((s) => {
  s.on("error", () => {});
  s.write("hello from the server");
  s.pause();
});
server.listen(0, () => {
  const port = (server.address() as any).port;
  const c: any = net.connect(port, "127.0.0.1", () => {
    for (let i = 0; i < 4; i++) {
      c.write(Buffer.alloc(1 << 22, 97), (e: any) => console.log("cb", i, e ? e.code : "ok"));
    }
    c.pause();
    setTimeout(() => {
      show("before", c);
      c.destroy();
      show("destroyed", c);
    }, 100);
  });
  c.on("error", (e: any) => console.log("error", e.code));
  c.on("close", () => {
    show("close", c);
    setTimeout(() => {
      show("later", c);
      process.exit(1);
    }, 20);
  });
});
