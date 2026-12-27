// The peer answers and stops reading in the middle of a large TLS write: the answer is read while the write is still stuck,
// on TLS 1.3 and 1.2, and the whole write goes through once the peer reads again.
import * as fs from "node:fs";
import * as tls from "node:tls";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");
const huge = Buffer.alloc(32 * 1024 * 1024, 97);

function send(s: any, done: () => void): void {
  s.write(huge, done);
  s.end();
}

function exchange(version: "TLSv1.2" | "TLSv1.3"): Promise<void> {
  return new Promise<void>((done) => {
    let got = 0;
    let resume: () => void = () => {};
    const srv = tls.createServer({ key, cert, maxVersion: version }, (c) => {
      let first = true;
      resume = () => {
        c.resume();
      };
      c.on("data", (d: Buffer) => {
        got += d.length;
        if (!first) return;
        first = false;
        c.pause();
        c.write("answer");
      });
      c.on("end", () => console.log(version, "server got", got));
    });
    srv.listen(0, () => {
      const s = tls.connect({ port: (srv.address() as any).port, host: "localhost", ca }, () => {
        send(s, () => console.log(version, "written"));
      });
      s.on("data", (d: Buffer) => {
        console.log(version, "client read", d.toString());
        resume();
      });
      s.on("close", (hadError: boolean) => {
        console.log(version, "client close", hadError);
        srv.close(() => done());
      });
    });
  });
}

async function main(): Promise<void> {
  await exchange("TLSv1.3");
  await exchange("TLSv1.2");
}

main();
