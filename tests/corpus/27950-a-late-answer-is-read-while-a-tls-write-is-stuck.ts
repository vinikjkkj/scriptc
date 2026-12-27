// The peer stops reading, and answers only once our large TLS write is stuck: the answer is still read.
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

function exchange(maxVersion: "TLSv1.2" | "TLSv1.3"): Promise<void> {
  const label = maxVersion;
  return new Promise<void>((done) => {
    let got = 0;
    let written = false;
    let resume: () => void = () => {};
    const srv = tls.createServer({ key, cert }, (c) => {
      let first = true;
      resume = () => {
        c.resume();
      };
      c.on("data", (d: Buffer) => {
        got += d.length;
        if (!first) return;
        first = false;
        c.pause();
        setTimeout(() => c.write("answer"), 1000);
      });
      c.on("end", () => console.log(label, "server got", got));
    });
    srv.listen(0, () => {
      const s = tls.connect({ port: (srv.address() as any).port, host: "localhost", ca, maxVersion }, () => {
        send(s, () => {
          written = true;
        });
      });
      s.on("data", (d: Buffer) => {
        console.log(label, "client read", d.toString());
        resume();
      });
      s.on("close", (hadError: boolean) => {
        console.log(label, "written", written);
        console.log(label, "client close", hadError);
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
