// Every certificate verification failure reaches https.request, tls.connect and
// fetch with Node's code and message.
import * as tls from "node:tls";
import * as https from "node:https";
import { readFileSync } from "node:fs";

const dir = "tests/fixtures/server/certs/";
const pem = (n: string): string => readFileSync(dir + n, "utf8");
const ca = pem("ca.pem");
const key = pem("localhost-key.pem");

type Case = { name: string; cert: string; key: string; trust: boolean };
const cases: Case[] = [
  { name: "untrusted-leaf", cert: pem("localhost.pem"), key, trust: false },
  { name: "self-signed", cert: pem("selfsigned.pem"), key: pem("selfsigned-key.pem"), trust: false },
  { name: "self-signed-in-chain", cert: pem("localhost.pem") + ca, key, trust: false },
  { name: "expired", cert: pem("expired.pem"), key, trust: true },
  { name: "altname", cert: pem("alt.pem"), key: pem("alt-key.pem"), trust: true },
];

function show(tag: string, e: any): void {
  console.log(tag, e.code, "|", e.message);
  if (e.code === "ERR_TLS_CERT_ALTNAME_INVALID") {
    console.log(tag, "reason", e.reason, "| host", e.host, "| cert", e.cert.subject.CN, e.cert.subjectaltname);
  }
}

function run(at: number): void {
  if (at === cases.length) return;
  const c = cases[at];
  const server = https.createServer({ cert: c.cert, key: c.key }, (_q, r) => {
    r.end("ok");
  });
  server.listen(0, "127.0.0.1", () => {
    const port = (server.address() as { port: number }).port;
    const trusted: string = c.trust ? ca : "";
    const socket = tls.connect({ port, host: "127.0.0.1", ca: trusted }, () => console.log(c.name, "tls connected"));
    socket.on("error", (e) => show(c.name + " tls", e));
    socket.on("close", () => {
      const req = https.request({ host: "127.0.0.1", port, path: "/", ca: trusted }, () => console.log(c.name, "response"));
      req.on("error", (e) => show(c.name + " https", e));
      req.on("close", () => {
        fetch("https://127.0.0.1:" + port + "/")
          .then(() => console.log(c.name, "fetched"))
          .catch((e: any) => console.log(c.name, "fetch", e.message, e.cause.code, "|", e.cause.message))
          .finally(() => {
            server.close();
            run(at + 1);
          });
      });
      req.end();
    });
  });
}
run(0);
