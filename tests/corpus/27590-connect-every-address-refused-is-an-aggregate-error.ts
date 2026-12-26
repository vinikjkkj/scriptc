/* eslint-disable @typescript-eslint/no-explicit-any -- the error shapes are what the row is about */
// A dial that fails on every address of a name answers with Node's AggregateError; a lone address keeps its own system error. The port is one this program bound and closed, so it is printed as P.
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as tls from "node:tls";

let port = 0;
const hide = (s: string): string => s.split(String(port)).join("P");
const one = (e: any): string => [e.name, hide(e.message), e.code, e.syscall, e.address, e.port === port ? "P" : e.port, typeof e.errno, e instanceof Error].join(" | ");
const show = (tag: string, e: any): void => {
  console.log(tag, e.name, JSON.stringify(hide(e.message)), e.code, e instanceof AggregateError, hide(String(e)));
  if (Array.isArray(e.errors)) for (const x of e.errors) console.log("   ", one(x));
  else console.log("   ", one(e));
};
type Step = (done: () => void) => void;
const socket = (tag: string, open: () => net.Socket): Step => (done) => {
  const s = open();
  s.on("error", (e: Error) => show(tag, e));
  s.on("close", () => done());
};
const request = (tag: string, open: () => http.ClientRequest): Step => (done) => {
  const r = open();
  r.on("error", (e: Error) => show(tag, e));
  r.on("close", () => done());
};
const viaFetch: Step = (done) => {
  void (async () => {
    try {
      await fetch("http://localhost:" + String(port) + "/");
    } catch (e: any) {
      console.log("fetch", e.name, e.message, e.cause?.name, e.cause?.code);
      for (const x of e.cause?.errors ?? [e.cause]) console.log("   ", hide(x.message), x.code);
    }
    done();
  })();
};
const steps: Step[] = [
  socket("net-name", () => net.connect({ port, host: "localhost" })),
  socket("net-positional", () => net.connect(port, "localhost")),
  socket("net-no-host", () => net.connect({ port })),
  socket("net-port-only", () => net.connect(port)),
  (done) => {
    const s = new net.Socket();
    s.on("error", (e: Error) => show("socket-connect-name", e));
    s.on("close", () => done());
    s.connect(port, "localhost");
  },
  socket("tls-name", () => tls.connect({ port, host: "localhost" })),
  request("http-name", () => http.get({ host: "localhost", port })),
  request("https-name", () => https.get({ host: "localhost", port })),
  viaFetch,
  socket("net-address", () => net.connect({ port, host: "127.0.0.1" })),
];
const run = (i: number): void => {
  const step = steps[i];
  if (step === undefined) console.log("done");
  else step(() => run(i + 1));
};
const probe = net.createServer();
probe.listen(0, "127.0.0.1", () => {
  port = (probe.address() as { port: number }).port;
  probe.close(() => run(0));
});
