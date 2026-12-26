// A yes or no: does 'connect' come before the socket is open? The first address refuses and the second never answers, so no
// 'connect' may fire at all; the idle timer ends the dial. A 'connect' here names the address it was wrongly announced for.
import * as net from "node:net";

const probe = net.createServer();
probe.listen(0, "127.0.0.1", () => {
  const port = (probe.address() as { port: number }).port;
  probe.close(() => {
    let early = 0;
    const run = (i: number): void => {
      if (i === 20) {
        console.log("early connect", early, "of 20");
        return;
      }
      const s = net.connect({
        port,
        host: "hole.example",
        autoSelectFamily: true,
        lookup: (_h: string, _o: unknown, cb: (e: Error | null, a: { address: string; family: number }[]) => void) =>
          cb(null, [{ address: "127.0.0.1", family: 4 }, { address: "10.99.0.2", family: 4 }]),
      });
      s.setTimeout(400);
      s.on("connect", () => {
        early++;
        if (i === 0) console.log("connect fired for", s.remoteAddress);
        s.destroy();
      });
      s.on("timeout", () => {
        if (i === 0) console.log("timeout");
        s.destroy();
      });
      s.on("error", (e: Error) => {
        if (i === 0) console.log("error", e.name, e.message.replace(/:[0-9]+$/, ":P"));
        s.destroy();
      });
      s.on("close", () => run(i + 1));
    };
    run(0);
  });
});
