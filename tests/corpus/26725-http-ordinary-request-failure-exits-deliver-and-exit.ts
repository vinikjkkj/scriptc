// Every way an ordinary request (no agent, and Node's own http.Agent) ends in
// an error: 'error' and 'close' arrive and the program exits.
import * as http from "node:http";
import * as https from "node:https";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";

const server = http.createServer((q, s) => {
  if (q.url === "/hangup") {
    q.socket.destroy();
    return;
  }
  if (q.url === "/partial") {
    s.writeHead(200);
    s.write("part");
    return;
  }
  // "/never": no answer
});
const secure = https.createServer(
  { cert: readFileSync("tests/fixtures/server/certs/localhost.pem"), key: readFileSync("tests/fixtures/server/certs/localhost-key.pem") },
  (_q, s) => {
    s.end("no");
  },
);

const legs: string[] = [
  "destroy", "destroy-error", "destroy-on-timeout", "hangup",
  "destroy-after-response", "refused", "untrusted-certificate",
];

function run(port: number, securePort: number, freePort: number, agent: http.Agent | undefined, leg: string, done: () => void): void {
  const tag = (agent === undefined ? "default " : "agent ") + leg;
  const onError = (e: any): void => console.log(tag, "error", e.code, e.code === undefined ? e.message : "");
  const onClose = (): void => {
    console.log(tag, "close");
    done();
  };
  if (leg === "untrusted-certificate") {
    const tls = https.request({ host: "127.0.0.1", port: securePort, path: "/" }, () => console.log(tag, "response"));
    // the message only: the error's code is not set natively for this request
    tls.on("error", (e: any) => console.log(tag, "error", String(e.message).startsWith("unable to verify")));
    tls.on("close", onClose);
    tls.end();
    return;
  }
  const path = leg === "hangup" ? "/hangup" : leg.includes("response") ? "/partial" : "/never";
  const req = http.request({ host: "127.0.0.1", port: leg === "refused" ? freePort : port, path, agent }, (res) => {
    console.log(tag, "response", res.statusCode);
    res.on("data", () => {});
    if (leg === "destroy-after-response") req.destroy(new Error("late"));
  });
  req.on("error", onError);
  req.on("close", onClose);
  if (leg === "destroy-on-timeout") {
    req.setTimeout(50, () => {
      console.log(tag, "timeout");
      req.destroy();
    });
  }
  req.end();
  if (leg === "destroy") req.destroy();
  if (leg === "destroy-error") req.destroy(new Error("mine"));
}

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  secure.listen(0, "127.0.0.1", () => {
    const securePort = (secure.address() as { port: number }).port;
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const freePort = (probe.address() as { port: number }).port;
      probe.close(() => {
        const agent = new http.Agent({ timeout: 5000 });
        let at = 0;
        const next = (): void => {
          if (at === legs.length * 2) {
            server.close();
            secure.close(() => console.log("done"));
            return;
          }
          const i = at++;
          run(port, securePort, freePort, i < legs.length ? undefined : agent, legs[i % legs.length], next);
        };
        next();
      });
    });
  });
});
