// Small writes over TLS into a peer that is not reading yet: the queue grows while a record is pending, and no byte is lost.
import * as fs from "node:fs";
import * as tls from "node:tls";
const key = fs.readFileSync("tests/fixtures/server/certs/localhost-key.pem");
const cert = fs.readFileSync("tests/fixtures/server/certs/localhost.pem");
const ca = fs.readFileSync("tests/fixtures/server/certs/ca.pem");
const parts: string[] = [];
for (let i = 0; i < 40000; i++) parts.push(String(i).padStart(9, "0") + "|" + "y".repeat(490));
const all = parts.join("");
// The server starts reading when the client has written everything, whichever of the two happens last.
let written = false;
let startReading: (() => void) | null = null;
const readWhenBoth = (): void => {
  if (written && startReading !== null) startReading();
};
const server = tls.createServer({ key, cert }, (c) => {
  // Joined once at the end: testing the growing string on every chunk makes the engine copy it every time.
  const got: string[] = [];
  c.pause();
  c.on("data", (d: Buffer) => {
    const text = String(d);
    got.push(text);
    if (text.endsWith("!")) {
      const whole = got.join("");
      let k = 0;
      while (k < all.length && whole[k] === all[k]) k++;
      console.log("server got", whole.length - all.length - 1, k === all.length ? -1 : k);
      c.end("ok");
    }
  });
  startReading = () => { c.resume(); };
  readWhenBoth();
});
server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const s = tls.connect({ port, host: "127.0.0.1", ca, servername: "localhost" }, () => {
    let i = 0;
    const tick = setInterval(() => {
      for (let j = 0; j < 400 && i < parts.length; j++) s.write(parts[i++]);
      if (i === parts.length) {
        clearInterval(tick);
        s.write("!");
        written = true;
        readWhenBoth();
      }
    }, 5);
  });
  s.on("data", (b: Buffer) => {});
  s.on("end", () => { server.close(); });
});
