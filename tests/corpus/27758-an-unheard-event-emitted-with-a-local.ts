// An event nothing listens to is a no-op whatever its arguments are: a destructured local beside the request it
// answers, as a proxy agent announces the reply to its CONNECT.
import { EventEmitter } from "node:events";
import * as http from "node:http";

interface Reply {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
}

async function answer(): Promise<{ connect: Reply; rest: string }> {
  return { connect: { statusCode: 200, headers: {} }, rest: "tail" };
}

class Proxy extends EventEmitter {
  async announce(req: http.ClientRequest): Promise<boolean> {
    const { connect, rest } = await answer();
    const heard = this.emit("proxyConnect", connect, req);
    console.log(connect.statusCode, rest);
    return heard;
  }
}

const req = http.request({ host: "127.0.0.1", port: 1 });
req.on("error", () => {});
new Proxy().announce(req).then((heard) => {
  console.log(heard);
  req.destroy();
});
