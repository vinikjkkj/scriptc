// What agent.addRequest receives: every member the caller wrote, the URL's
// parts under them, a signal the request took removed, then port and host.
import * as http from "node:http";
import * as https from "node:https";

function show(options: any): void {
  console.log(Object.keys(options).join(","));
  console.log(" ", options.protocol, options.hostname, options.host, options.port, options.path,
    options.method, options.rejectUnauthorized, options.custom, typeof options.agent,
    typeof options.signal, typeof options.headers);
  console.log(" ", options.hash, options.search, options.pathname, options.href, options.auth);
}

class Recorder {
  protocol: string;
  constructor(protocol: string) {
    this.protocol = protocol;
  }
  addRequest(req: any, options: any): void {
    show(options);
    req.onSocket(null, new Error("recorded " + options.host));
  }
}

const plain = new Recorder("http:");
const secure = new Recorder("https:");
const untyped: any = new Recorder("http:");
const headers: Record<string, string> = { "x-one": "1" };

function quiet(req: any): void {
  req.on("error", (e: Error) => console.log("error", e.message));
  req.end();
}

function run(signal: AbortSignal | undefined): void {
  quiet(http.request({ host: "h", port: 81, path: "/p", headers, agent: plain as unknown as http.Agent }));
  quiet(http.request({ agent: plain as unknown as http.Agent }));
  quiet(http.request("http://u%20s:p@h:5/x?q=1#z", { method: "PUT", agent: plain as unknown as http.Agent }));
  quiet(https.request({ hostname: "h", agent: secure as unknown as https.Agent, rejectUnauthorized: false, ca: "pem", custom: 7, signal }));
  quiet(https.request("https://h/x", { method: "POST", headers: {}, agent: secure as unknown as https.Agent }));
  quiet(http.get({ agent: untyped, port: 7, custom: "u" }));
}

run(undefined);
run(new AbortController().signal);
