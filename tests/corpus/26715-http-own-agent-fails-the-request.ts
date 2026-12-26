// The failure arm of an agent: req.onSocket(null, error) reaches the request's
// 'error', then 'close'; an untyped agent drives the request dynamically.
import http from "node:http";

class Refusing {
  addRequest(req: any, options: any): void {
    console.log("addRequest", options.method, options.path);
    req.on("socket", () => console.log("never: socket"));
    req.onSocket(null, new Error("tunnel refused for " + options.path));
  }
}

const agent = new Refusing();
const req = http.request({ host: "127.0.0.1", port: 9, path: "/a", agent: agent as unknown as http.Agent });
req.on("error", (e) => console.log("error", e.message));
req.on("close", () => console.log("close", req.destroyed));
req.end("body nobody reads");
console.log("returned", req.destroyed);
