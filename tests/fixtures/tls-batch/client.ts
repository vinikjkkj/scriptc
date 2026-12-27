import * as net from "node:net";
import * as tls from "node:tls";

/** usage: client <port> <proxyPort or 0>: writes blocks of different sizes into a peer that reads late, then ends. */
const port = Number(process.argv[2]);
const proxy = Number(process.argv[3]);
const sizes = [1, 16384, 16385, 100000, 2000000, 7, 3000000, 65536];

function run(socket: tls.TLSSocket): void {
  let drains = 0;
  socket.on("drain", () => drains++);
  let told = 0;
  let k = 0;
  for (const n of sizes) {
    const block = Buffer.alloc(n);
    for (let i = 0; i < n; i++) block[i] = (i * 31 + n) & 0xff;
    const mine = k++;
    socket.write(block, () => {
      console.log("written", mine, told++ === mine);
    });
  }
  socket.end(() => console.log("finish", socket.bytesWritten, socket.writableLength, drains));
  let reply = "";
  socket.on("data", (d: Buffer) => (reply += d.toString()));
  socket.on("end", () => console.log("peer", reply));
  socket.on("close", () => {
    console.log("close");
    process.exit(0);
  });
}

if (proxy === 0) {
  const s = tls.connect({ port, host: "127.0.0.1", rejectUnauthorized: false }, () => run(s));
} else {
  const raw = net.connect(proxy, "127.0.0.1", () => {
    raw.write(`CONNECT 127.0.0.1:${port} HTTP/1.1\r\nHost: x\r\n\r\n`);
  });
  raw.once("data", () => {
    const s = tls.connect({ socket: raw, rejectUnauthorized: false }, () => run(s));
  });
}
