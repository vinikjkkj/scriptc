// A dial by name looks the name up off the loop: the socket has no address when connect() returns, ticks and
// promise jobs run before any 'connect', ten dials all arrive, a failed name is the async ENOTFOUND, a socket
// destroyed or timed out while its lookup runs gets no 'connect', and bytes written before the answer are sent.
import net from "node:net";

const received: string[] = [];
const server = net.createServer((c) => {
  c.on("data", (d) => received.push(String(d)));
  c.on("end", () => c.end());
});

function written(port: number, next: () => void): void {
  const s = net.connect(port, "localhost");
  console.log("written: connect() returned, address", String(s.remoteAddress));
  s.write("early");
  process.nextTick(() => console.log("written: tick before connect"));
  void Promise.resolve().then(() => console.log("written: promise job before connect"));
  s.on("data", () => {});
  s.on("connect", () => {
    console.log("written: connect", String(s.remoteAddress));
    s.end();
  });
  s.on("close", () => {
    console.log("written: close, server got", received.join(""));
    next();
  });
}

function unknownName(port: number, next: () => void): void {
  const s = net.connect(port, "nope.invalid", () => console.log("unknown: WRONG connect"));
  console.log("unknown: connect() returned");
  s.on("error", (e: NodeJS.ErrnoException) => console.log("unknown:", String(e.code), e.message));
  s.on("close", () => next());
}

function destroyed(port: number, next: () => void): void {
  const s = net.connect(port, "localhost", () => console.log("destroyed: WRONG connect"));
  s.on("error", () => console.log("destroyed: WRONG error"));
  s.on("close", (hadError) => {
    console.log("destroyed: close", hadError);
    setTimeout(next, 50);
  });
  s.destroy();
}

function ten(port: number, next: () => void): void {
  let connected = 0;
  let left = 10;
  for (let i = 0; i < 10; i++) {
    const s = net.connect(port, "localhost");
    s.setTimeout(5000);
    s.on("data", () => {});
    s.on("connect", () => {
      connected++;
      s.destroy();
    });
    s.on("close", () => {
      if (--left === 0) {
        console.log("ten: connected", connected);
        next();
      }
    });
  }
  console.log("ten: asked, connected", connected);
}

server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  written(port, () => unknownName(port, () => destroyed(port, () => ten(port, () => server.close()))));
});
