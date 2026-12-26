// The agent-base shape: a JavaScript subclass of http.Agent whose connect() chooses the socket.
import * as http from "node:http";
import { Direct } from "./fixtures/26728-agent-base/direct.cjs";

const server = http.createServer((q, r) => { r.end("hello " + q.url); });
server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const agent = new Direct();
  http.get("http://127.0.0.1:" + port + "/x", { agent }, (res) => {
    let body = "";
    res.on("data", (d) => (body += String(d)));
    res.on("end", () => { console.log(res.statusCode, body); server.close(); });
  });
});
