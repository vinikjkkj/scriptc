// A response replayed by push() into an unwritable socket an agent hands the request (a proxy's refusal), and the
// https caller frame a request shows while it reads its agent.
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";

class Replay extends http.Agent {
  createConnection() {
    const fake = new net.Socket({ writable: false });
    fake.readable = true;
    return fake;
  }
}

const agent = new Replay({ keepAlive: false });
const req = http.request({ host: "127.0.0.1", port: 1, path: "/", agent }, (res) => {
  let body = "";
  res.on("data", (d) => { body += d; });
  res.on("end", () => console.log("response", res.statusCode, body));
});
req.on("error", (e) => console.log("error", e.message));
function replay(s) {
  console.log("listening", s.listenerCount("data") > 0, s.writable);
  s.push(Buffer.from("HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 6\r\n\r\nden"));
  s.push(Buffer.from("ied"));
  s.push(null);
}
req.once("socket", (s) => replay(s));
req.end();

const sniff = {
  get protocol() {
    return new Error().stack.includes("node:https:") ? "https:" : "http:";
  },
  addRequest(r) {
    console.log("https caller seen", this.protocol);
    r.on("error", () => {});
    r.destroy();
  },
};
https.request({ host: "127.0.0.1", port: 1, agent: sniff }).on("error", () => {});
console.log("outside", new Error().stack.includes("node:https:"));
