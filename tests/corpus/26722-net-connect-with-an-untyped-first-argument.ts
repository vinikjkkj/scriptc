// net.connect / net.createConnection decide between an options object and a
// port from the VALUE, so an untyped first argument takes either shape.
import * as net from "node:net";

function untyped(value: any): any {
  return value;
}

const server = net.createServer((socket) => {
  socket.end("hi");
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const shapes: string[] = ["options", "options+listener", "port+host+listener", "port+listener"];
  let at = 0;
  function next(): void {
    if (at === shapes.length) {
      server.close();
      return;
    }
    const shape = shapes[at];
    at++;
    let body = "";
    function listener(): void {
      console.log(shape, "connected");
    }
    const options: any = {};
    options.port = port;
    options.host = "127.0.0.1";
    let socket: net.Socket;
    if (shape === "options") socket = net.connect(options);
    else if (shape === "options+listener") socket = net.createConnection(options, listener);
    else if (shape === "port+host+listener") socket = net.connect(untyped(port), "127.0.0.1", listener);
    else socket = net.connect(untyped(port), listener);
    socket.on("data", (chunk) => {
      body += String(chunk);
    });
    socket.on("close", () => {
      console.log(shape, "body", body);
      next();
    });
  }
  next();
});
