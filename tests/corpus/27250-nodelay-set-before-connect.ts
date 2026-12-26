// setNoDelay(true) on a socket that has not connected yet (pg's order) must reach the dialled connection: without it every
// round whose second small write waits for the first one's ACK costs a delayed-ACK interval (40 ms on Linux).
import * as net from "node:net";

const ROUNDS = 100;

const server = net.createServer((peer) => {
  let got = 0;
  peer.on("data", (chunk: Buffer) => {
    got += chunk.length;
    while (got >= 2) {
      got -= 2;
      peer.write("r");
    }
  });
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const client = new net.Socket();
  let round = 0;
  let started = 0;
  const send = (): void => {
    client.write("a");
    client.write("b");
  };
  client.on("data", () => {
    round++;
    if (round < ROUNDS) {
      send();
      return;
    }
    console.log("rounds", round);
    console.log("no delayed-ACK stall", Date.now() - started < 1500);
    client.end();
    server.close();
  });
  client.setNoDelay(true);
  client.connect(port, "127.0.0.1", () => {
    started = Date.now();
    send();
  });
});
