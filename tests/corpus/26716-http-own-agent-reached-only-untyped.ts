// An Agent-like object that reaches the request only as an `any` value, with
// no typed agent anywhere in the program, next to a real http.Agent that also
// arrives untyped and keeps its own behavior.
import * as http from "node:http";

class Refusing {
  calls = 0;
  addRequest(req: any, options: any): void {
    this.calls++;
    console.log("addRequest", options.host, options.port, options.method, options.path);
    req.onSocket(null, new Error("refused by the agent"));
  }
}

function send(agent: any, port: number, done: () => void): void {
  const req = http.request({ host: "127.0.0.1", port, agent }, (res) => {
    let body = "";
    res.on("data", (d) => (body += d));
    res.on("end", () => {
      console.log("response", res.statusCode, body);
      done();
    });
  });
  req.on("error", (e: Error) => {
    console.log("error", e.message);
    done();
  });
  req.end();
}

const server = http.createServer((req, res) => res.end(req.method + " " + req.url));
server.listen(0, () => {
  const port = (server.address() as { port: number }).port;
  const bag: any[] = [new Refusing(), new http.Agent()];
  send(bag[1], port, () => {
    send(bag[0], 9, () => {
      console.log("calls", bag[0].calls);
      server.close();
    });
  });
});
