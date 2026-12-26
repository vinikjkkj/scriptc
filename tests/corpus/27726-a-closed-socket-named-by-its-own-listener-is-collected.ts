import net from "node:net";

// Every connection leaves a ring behind: the socket's own listeners name the socket. The collector takes them while later
// connections are still open, so each round also reads the properties of the one before it.
const rounds = 300;
let done = 0;
let closed = 0;
let previous: net.Socket | undefined;
let seen = 0;

const server = net.createServer((socket) => {
  socket.on("error", () => socket.destroy());
  socket.on("data", (d: Buffer) => socket.end(d));
  socket.on("close", () => {
    closed++;
  });
});

server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const next = (): void => {
    const socket = net.connect(port, "127.0.0.1", () => socket.write(`r${String(done)}`));
    const holder: { socket: net.Socket } = { socket };
    let text = "";
    socket.on("data", (d: Buffer) => {
      text += d.toString();
    });
    socket.once("error", () => socket.destroy());
    holder.socket.on("timeout", () => holder.socket.destroy());
    socket.on("close", () => {
      if (text === `r${String(done)}`) done++;
      if (previous !== undefined && previous.destroyed) seen++;
      if (done % 100 === 0) previous = undefined;
      else previous = socket;
      if (done < rounds) next();
      else {
        console.log("answered", done, "seen", seen);
        server.close(() => console.log("server closed", closed));
      }
    });
  };
  next();
});
