import { randomFill } from "node:crypto";
import { readFile } from "node:fs";
import net from "node:net";

// Names behind a resolver that never answers: the lookups must hold up nothing else. The rig points resolv.conf at a
// black hole with a 3 s timeout, so each lookup takes that long and ends in EAI_AGAIN. stdout has to match Node's.
const started = Date.now();
const DIALS = 8;
let failed = 0;
let ticks = 0;
const codes = new Set<string>();
// A pool completion and a connect to loopback race for the same poll: they are reported together, in name order.
const early: string[] = [];

const server = net.createServer((c) => c.on("error", () => {}));
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const ticker = setInterval(() => ticks++, 100);
  let left = DIALS + 2;
  const done = (): void => {
    if (--left !== 0) return;
    clearInterval(ticker);
    console.log(early.sort().join("; "));
    console.log("codes", [...codes].sort().join(","), "failed", failed);
    console.log("took 9 s or more", Date.now() - started >= 9000);
    server.close();
  };
  for (let i = 0; i < DIALS; i++) {
    const s = net.connect(port, `s${i}.slow.example`, () => console.log("WRONG connect"));
    s.on("error", (e: NodeJS.ErrnoException) => {
      if (failed === 0) console.log("first failure after 20 ticks or more", ticks >= 20);
      failed++;
      codes.add(String(e.code));
    });
    s.on("close", done);
  }
  // timed out, then destroyed, while its lookup is still queued
  const timed = net.connect(port, "timed.slow.example", () => console.log("WRONG connect"));
  timed.setTimeout(500, () => {
    console.log("timeout while looking up, failures so far", failed);
    timed.destroy();
  });
  timed.on("error", () => console.log("WRONG error"));
  timed.on("close", done);
  const literal = net.connect(port, "127.0.0.1", () => {
    early.push("dial by address connected, failures so far " + failed);
    literal.destroy();
  });
  literal.on("close", done);
  randomFill(Buffer.alloc(100000), () => early.push("random fill done, failures so far " + failed));
  readFile("/etc/hostname", () => early.push("file read, failures so far " + failed));
});
