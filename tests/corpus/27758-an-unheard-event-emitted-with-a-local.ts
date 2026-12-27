// An event nothing listens to is a no-op whatever its arguments are: a destructured local beside the request it
// answers, as a generic proxy agent announces the reply to its CONNECT and discards the result.
import * as http from "node:http";

interface Reply {
  statusCode: number;
  headers: Record<string, string>;
}

async function answer(): Promise<{ connect: Reply; rest: string }> {
  return { connect: { statusCode: 200, headers: {} }, rest: "tail" };
}

class Proxy<Uri extends string> extends http.Agent {
  readonly target: Uri;
  constructor(target: Uri) {
    super();
    this.target = target;
  }

  async announce(req: http.ClientRequest): Promise<void> {
    const { connect, rest } = await answer();
    this.emit("proxyConnect", connect, req);
    console.log(this.target, connect.statusCode, rest);
  }
}

const req = http.request({ host: "127.0.0.1", port: 1 });
req.on("error", () => {});
new Proxy("proxy").announce(req).then(() => {
  req.destroy();
});
