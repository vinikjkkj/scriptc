// An agent that is told no protocol finds "https" in the stack of the call that asked (agent-base 9 does): every way
// into a request has to leave that trace where Node leaves it.
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as tls from "node:tls";
import { readFileSync } from "node:fs";

const cert = readFileSync("tests/fixtures/server/certs/localhost.pem");
const key = readFileSync("tests/fixtures/server/certs/localhost-key.pem");

let way = "";

function fromStack(): boolean {
  const { stack } = new Error();
  if (typeof stack !== "string") return false;
  return stack.split("\n").some((l) => l.indexOf("(https.js:") !== -1 || l.indexOf("node:https:") !== -1);
}

class Deciding extends http.Agent {
  isSecureEndpoint(options?: any): boolean {
    if (options) {
      if (typeof options.secureEndpoint === "boolean") return options.secureEndpoint;
      if (typeof options.protocol === "string") return options.protocol === "https:";
    }
    return fromStack();
  }

  createSocket(req: http.ClientRequest, options: any, cb: (err: Error | null, s?: any) => void): void {
    const secure = this.isSecureEndpoint(options);
    console.log(way, "secureEndpoint", secure, "protocol", String(options.protocol));
    const port = Number(options.port);
    cb(null, secure ? tls.connect({ host: "localhost", port, ca: cert }) : net.connect({ host: "localhost", port }));
  }
}

Object.defineProperty(Deciding.prototype, "protocol", {
  configurable: true,
  get(this: Deciding) {
    const answer = this.isSecureEndpoint() ? "https:" : "http:";
    console.log(way, "asked protocol", answer);
    return answer;
  },
  set() {},
});

const plain = http.createServer((_q, s) => s.end("plain"));
const secure = https.createServer({ cert, key }, (_q, s) => s.end("secure"));
secure.on("upgrade", (_q, socket) => socket.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n"));

function answer(req: http.ClientRequest, done: () => void): void {
  req.on("error", (e: any) => {
    console.log(way, "error", e.code);
    done();
  });
  req.on("upgrade", (res, socket) => {
    console.log(way, "upgrade", res.statusCode);
    socket.destroy();
    done();
  });
}

function read(res: http.IncomingMessage, done: () => void): void {
  let body = "";
  res.on("data", (c) => (body += c));
  res.on("end", () => {
    console.log(way, res.statusCode, body);
    done();
  });
}

plain.listen(0, () => {
  secure.listen(0, () => {
    const port = (plain.address() as { port: number }).port;
    const securePort = (secure.address() as { port: number }).port;
    const ways: [string, (agent: http.Agent, done: () => void) => void][] = [
      ["https.request", (agent, done) => {
        const req = https.request({ host: "localhost", port: securePort, path: "/", agent }, (res) => read(res, done));
        answer(req, done);
        req.end();
      }],
      ["https.get", (agent, done) => {
        answer(https.get({ host: "localhost", port: securePort, path: "/", agent }, (res) => read(res, done)), done);
      }],
      // what ws does for wss: https.request with an upgrade and its own createConnection beside the agent
      ["wss dial", (agent, done) => {
        const req = https.request({
          host: "localhost", port: securePort, path: "/", agent,
          headers: { Connection: "Upgrade", Upgrade: "x" },
          createConnection: () => tls.connect({ host: "localhost", port: securePort, ca: cert }),
        });
        answer(req, done);
        req.end();
      }],
      ["http.request", (agent, done) => {
        const req = http.request({ host: "localhost", port, path: "/", agent }, (res) => read(res, done));
        answer(req, done);
        req.end();
      }],
      ["http.get", (agent, done) => {
        answer(http.get({ host: "localhost", port, path: "/", agent }, (res) => read(res, done)), done);
      }],
    ];
    let at = 0;
    const next = (): void => {
      const step = ways[at++];
      if (step === undefined) {
        plain.close();
        secure.close();
        return;
      }
      way = step[0];
      const agent = new Deciding();
      try {
        step[1](agent, () => {
          agent.destroy();
          next();
        });
      } catch (e: any) {
        console.log(way, "threw", e.code);
        next();
      }
    };
    next();
  });
});
