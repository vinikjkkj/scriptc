// A write that has completed is told so while a later write is still held: the peer does not read, so the second write can
// never leave, and the program destroys the socket from the first one's callback.
import * as net from "node:net";

const huge = Buffer.alloc(32 * 1024 * 1024, 97);

function writes(s: any, done: () => void): void {
  s.write("a", () => {
    console.log("small written");
    s.destroy();
    done();
  });
  s.write(huge);
}

const srv = net.createServer((c) => {
  c.on("error", () => {});
  c.pause();
  held.push(c);
});
const held: net.Socket[] = [];

srv.listen(0, "127.0.0.1", () => {
  const s = net.connect((srv.address() as any).port, "127.0.0.1", () => {
    writes(s, () => {});
  });
  s.on("close", (hadError: boolean) => {
    console.log("close", hadError);
    for (const c of held) c.destroy();
    srv.close(() => console.log("done"));
  });
});
