import * as https from "node:https";
import * as tls from "node:tls";

const mode = String(process.argv[2]);
const port = Number(process.argv[3]);
const size = Number(process.argv[4]);
const count = Number(process.argv[5]);
let done = 0;
let total = 0;
const finish = (): void => {
  console.log("got", total);
  process.exit(0);
};
if (mode === "echo") {
  const message = Buffer.alloc(size, 7);
  let pending = 0;
  const s = tls.connect({ port, host: "127.0.0.1", rejectUnauthorized: false }, () => {
    pending = size;
    s.write(message);
  });
  s.on("data", (d: Buffer) => {
    total += d.length;
    pending -= d.length;
    if (pending > 0) return;
    done++;
    if (done < count) {
      pending = size;
      s.write(message);
    } else finish();
  });
} else {
  const body = Buffer.alloc(mode === "get" ? 0 : size, 7);
  const one = (): void => {
    const req = https.request(
      { host: "127.0.0.1", port, path: "/" + (mode === "slow" ? "slow" : "0"), method: "POST", rejectUnauthorized: false, headers: { "content-length": String(body.length) } },
      (res) => {
        res.on("data", (d: Buffer) => { total += d.length; });
        res.on("end", () => {
          total += size;
          done++;
          if (done < count) one();
          else finish();
        });
      });
    req.end(body);

  };
  one();
}
