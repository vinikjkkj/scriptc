// An override may answer a narrower type than the method it overrides: an arm of the base's union, or a subclass.
import { createServer, connect, Socket } from "node:net";

class Dialer {
  open(port: number): Socket | undefined {
    return undefined;
  }
  label(kind: number): string | number {
    return kind;
  }
  describe(port: number): string {
    const socket = this.open(port);
    if (socket === undefined) return "no socket";
    socket.end();
    return "socket";
  }
}

class Direct extends Dialer {
  override open(port: number): Socket {
    return connect(port, "127.0.0.1");
  }
  override label(kind: number): string {
    return "kind " + kind;
  }
}

const server = createServer((socket) => socket.end());
server.listen(0, () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const dialers: Dialer[] = [new Dialer(), new Direct()];
  for (const dialer of dialers) console.log(dialer.describe(port), dialer.label(2));
  const direct = new Direct();
  const socket = direct.open(port);
  console.log(socket.destroyed, direct.label(3).toUpperCase());
  socket.destroy();
  setTimeout(() => server.close(), 100);
});
