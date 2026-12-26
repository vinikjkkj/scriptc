// An agent hands its socket over by hand, as socks-proxy-agent does: events of the program's own names on the request
// (arguments, order, once, the boolean emit answers, `this`), onSocket(socket) and onSocket(null, error).
import * as http from "node:http";
import * as net from "node:net";

const seen: string[] = [];
const failure = new Error("no route");

class Proxying extends http.Agent {
  addRequest(req: http.ClientRequest, options: any): void {
    console.log("add", String(options.path), req.emit("proxy", { proxy: "nobody" }));
    req.on("proxy", (info: any, extra: any) => console.log("proxy listener", info.proxy, extra, info.socket !== undefined));
    req.once("proxy", (info: any) => console.log("once", info.proxy));
    const socket = net.connect(Number(options.port), "127.0.0.1", () => {
      console.log("emit", req.emit("proxy", { proxy: "p1", socket }, 2));
      console.log("emit", req.emit("proxy", { proxy: "p2", socket }, 3));
      console.log("count", req.listenerCount("proxy"), req.emit("proxyConnect"));
      if (options.path === "/fail") {
        socket.destroy();
        req.onSocket(null as any, failure as any);
      } else {
        req.onSocket(socket);
      }
    });
  }
}

const server = http.createServer((q, s) => s.end(`hello ${q.url}`));
server.listen(0, () => {
  const port = (server.address() as net.AddressInfo).port;
  const agent = new Proxying();
  const ok = http.request({ host: "127.0.0.1", port, path: "/ok", agent: agent as any }, (res) => {
    let body = "";
    res.on("data", (d) => (body += String(d)));
    res.on("end", () => {
      console.log(body);
      const bad = http.request({ host: "127.0.0.1", port, path: "/fail", agent: agent as any });
      bad.on("error", (e) => {
        console.log("error", e.message, e === failure);
        plain(port);
      });
      bad.end();
    });
  });
  ok.end();
});

// A request no agent was given: its own names still work.
function plain(port: number): void {
  const req = http.request({ host: "127.0.0.1", port, path: "/plain" }, (res) => {
    res.resume();
    res.on("end", () => {
      console.log(seen.join(","));
      server.close();
    });
  });
  console.log(req.emit("proxy"), req.listenerCount("proxy"));
  const first = (n: number) => seen.push(`first ${n}`);
  req.on("proxy", first).on("proxy", (n: number) => seen.push(`second ${n}`));
  req.prependOnceListener("proxy", () => seen.push("zeroth"));
  console.log(req.emit("proxy", 1), req.emit("proxy", 2), req.listenerCount("proxy"));
  req.off("proxy", first);
  console.log(req.emit("proxy", 3), req.listenerCount("proxy"));
  req.end();
}
