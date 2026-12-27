// The peer answers and stops reading in the middle of a large TLS write: the answer is read while the write is still stuck,
// and the whole write goes through once the peer reads again.
// On Windows the answer is read before the write's callback, Node the other way, as before this row: an OPEN DEFECT
// (docs/sonnet-queue.md, "Windows: a TLS write's callback after the peer's end"), so there the callback is reported at 'close'.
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

function exchange(): Promise<void> {
  const label = "tls";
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
        c.write("answer");
      });
      c.on("end", () => console.log(label, "server got", got));
    });
    srv.listen(0, () => {
      const s = tls.connect({ port: (srv.address() as any).port, host: "localhost", ca }, () => {
        send(s, () => {
          written = true;
          if (process.platform !== "win32") console.log(label, "written");
        });
      });
      s.on("data", (d: Buffer) => {
        console.log(label, "client read", d.toString());
        resume();
      });
      s.on("close", (hadError: boolean) => {
        if (process.platform === "win32") console.log(label, "written", written);
        console.log(label, "client close", hadError);
        srv.close(() => done());
      });
    });
  });
}

async function main(): Promise<void> {
  await exchange();
}

main();
