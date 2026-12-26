import net from "node:net";

const total = 200;
const accepted: net.Socket[] = [];
const clients: net.Socket[] = [];
let served = 0;
let answered = 0;
let closed = 0;
let round = 1;

const server = net.createServer((socket) => {
  accepted.push(socket);
  socket.on("data", (d: Buffer) => {
    served++;
    socket.write(`${d.toString()}!`);
  });
});

const ask = (): void => {
  answered = 0;
  for (let i = clients.length - 1; i >= 0; i--) clients[i]!.write(`r${String(round)}`);
};

const check = (): void => {
  if (answered < total) return;
  console.log("round", round, "served", served, "answered", answered, "held", accepted.length);
  round++;
  if (round <= 3) {
    setTimeout(ask, 20);
    return;
  }
  for (const c of clients) c.end();
};

server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const open = (i: number): void => {
    const client = net.connect(port, "127.0.0.1", () => {
      if (i + 1 < total) open(i + 1);
      else setTimeout(ask, 20);
    });
    client.on("data", (d: Buffer) => {
      if (d.toString() === `r${String(round)}!`) answered++;
      check();
    });
    client.on("close", () => {
      closed++;
      if (closed === total) {
        console.log("closed", closed);
        server.close();
      }
    });
    clients.push(client);
  };
  open(0);
});

setTimeout(() => {
  console.log("stuck at round", round, "served", served, "answered", answered);
  process.exit(1);
}, 30000).unref();
