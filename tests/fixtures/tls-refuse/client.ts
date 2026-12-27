import * as https from "node:https";
import { Readable } from "node:stream";

const ports = [Number(process.argv[2]), Number(process.argv[3])];
const body = Buffer.alloc(16 * 1024 * 1024, 97);

function upload(label: string, port: number, piped: boolean): Promise<void> {
  return new Promise<void>((done) => {
    let answered = false;
    const req = https.request(
      { host: "127.0.0.1", port, method: "POST", rejectUnauthorized: false, headers: { "content-length": String(body.length) } },
      (res) => {
        answered = true;
        console.log(label, "response", res.statusCode);
        res.on("data", (d: Buffer) => console.log(label, "data", d.toString()));
        res.on("end", () => done());
      });
    req.on("error", (e: Error) => {
      if (answered) return;
      console.log(label, "lost", e.message);
      done();
    });
    if (piped) Readable.from([body]).pipe(req);
    else req.end(body);
  });
}

async function main(): Promise<void> {
  for (let round = 0; round < 3; round++) {
    await upload("end 1.3", ports[0]!, false);
    await upload("pipe 1.3", ports[0]!, true);
    await upload("end 1.2", ports[1]!, false);
    await upload("pipe 1.2", ports[1]!, true);
  }
  process.exit(0);
}

main();
