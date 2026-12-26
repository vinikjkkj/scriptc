// pause() asked on a socket that has not connected yet holds its data after the connect, until resume() (Node keeps the
// stream's flowing state across connect). resume() asked before connect, with no 'data' listener, still reaches 'close'.
import * as net from "node:net";

const server = net.createServer((peer) => {
  peer.write("hello");
  peer.end();
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const held = new net.Socket();
  let got = 0;
  held.pause();
  held.on("data", (chunk: Buffer) => {
    got += chunk.length;
  });
  held.on("close", () => {
    console.log("paused socket closed with", got);
    const drained = new net.Socket();
    drained.resume();
    drained.on("close", () => {
      console.log("resumed socket closed");
      server.close();
    });
    drained.connect(port, "127.0.0.1");
  });
  held.connect(port, "127.0.0.1", () => {
    setTimeout(() => {
      console.log("while paused", got);
      held.resume();
    }, 100);
  });
});
