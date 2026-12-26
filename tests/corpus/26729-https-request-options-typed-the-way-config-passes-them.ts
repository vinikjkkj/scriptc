// Config code hands request options over typed `| undefined`, and `ca` as a string, a Buffer or an array of them.
import * as https from "node:https";
import { readFileSync } from "node:fs";

const dir = "tests/fixtures/server/certs/";
const ca: string = readFileSync(dir + "ca.pem", "utf8");
const other: string = readFileSync(dir + "ca2.pem", "utf8");

type Config = {
  ca: string | Buffer | (string | Buffer)[] | undefined;
  port: number | undefined;
  path: string | undefined;
  method: string | undefined;
  timeout: number | undefined;
  rejectUnauthorized: boolean | undefined;
};

const cases: [string, Config["ca"], boolean | undefined, string | undefined, string | undefined][] = [
  ["text", ca, undefined, undefined, undefined],
  ["buffer", readFileSync(dir + "ca.pem"), true, "/b", "POST"],
  ["array", [other, readFileSync(dir + "ca.pem")], undefined, "/a", "PUT"],
  ["wrong anchor", [other], undefined, "/w", undefined],
  ["none", undefined, undefined, "/n", undefined],
  ["off", undefined, false, "/o", undefined],
];

const server = https.createServer(
  { cert: readFileSync(dir + "localhost.pem", "utf8"), key: readFileSync(dir + "localhost-key.pem", "utf8") },
  (q, r) => r.end(q.method + " " + q.url),
);
server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const run = (at: number): void => {
    if (at === cases.length) {
      server.close();
      return;
    }
    const [name, anchor, reject, path, method] = cases[at];
    const config: Config = { ca: anchor, port, path, method, timeout: at % 2 === 0 ? undefined : 30000, rejectUnauthorized: reject };
    const req = https.request(
      {
        host: "127.0.0.1",
        port: config.port,
        path: config.path,
        method: config.method,
        timeout: config.timeout,
        ca: config.ca,
        rejectUnauthorized: config.rejectUnauthorized,
      },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += String(d)));
        res.on("end", () => {
          console.log(name, res.statusCode, body);
          run(at + 1);
        });
      },
    );
    req.on("error", (e: any) => {
      console.log(name, "error", e.code);
      run(at + 1);
    });
    req.end();
  };
  run(0);
});
