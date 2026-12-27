// One socket's large TLS write does not hold the loop: another connection goes on being served while it goes out.
import * as fs from "node:fs";
import * as tls from "node:tls";

const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");
const size = 16 * 1024 * 1024;

function main(): void {
  let got = 0;
  let pings = 0;
  let finish: () => void = () => {};
  const sink = tls.createServer({ key, cert }, (c) => {
    c.on("data", (d: Buffer) => {
      got += d.length;
      if (got === size) finish();
    });
  });
  const echo = tls.createServer({ key, cert }, (c) => {
    c.on("data", (d: Buffer) => {
      c.write(d);
    });
  });
  sink.listen(0, () => {
    echo.listen(0, () => {
      const side = tls.connect({ port: (echo.address() as any).port, host: "localhost", ca }, () => {
        const up = tls.connect({ port: (sink.address() as any).port, host: "localhost", ca }, () => {
          finish = () => {
            console.log("got", got, "others were served", pings > 40);
            finish = () => {};
            up.destroy();
            side.destroy();
            sink.close();
            echo.close();
          };
          up.write(Buffer.alloc(size, 97));
          side.write("p");
        });
      });
      side.on("data", () => {
        if (got === size) return;
        pings++;
        side.write("p");
      });
    });
  });
}

main();
