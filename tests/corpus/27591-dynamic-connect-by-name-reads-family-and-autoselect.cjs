/* eslint-disable @typescript-eslint/no-require-imports -- the checked-dynamic lane is the .cjs program */
// The checked-dynamic connect dials a name as Node does: localhost and no host try both families, and family and autoSelectFamily: false narrow it.
const net = require("node:net");
// the ports are the probe server's and one this program bound and closed, so they are printed as P
const scrub = (text) => String(text).replace(/(127\.0\.0\.1|::1):[0-9]+/g, "$1:P");
const show = (tag, e) => console.log(tag, e.name, e.code, scrub(e.message), e.errors ? e.errors.map((x) => x.address).join(",") : e.address);
const steps = [];
const add = (tag, open) => steps.push((done) => {
  const s = open();
  s.on("error", (e) => show(tag, e));
  s.on("connect", () => { console.log(tag, "connected", s.remoteAddress); s.destroy(); });
  s.on("close", done);
});
const run = (i) => (i === steps.length ? console.log("done") : steps[i](() => run(i + 1)));
const server = net.createServer((c) => c.on("error", () => {}));
const probe = net.createServer();
probe.listen(0, "127.0.0.1", () => {
  const dead = probe.address().port;
  probe.close(() => server.listen(0, "127.0.0.1", () => {
    const live = server.address().port;
    for (const [n, port] of [["live", live], ["dead", dead]]) {
      add(n + " bag localhost", () => net.connect({ port, host: "localhost" }));
      add(n + " bag nohost", () => net.connect({ port }));
      add(n + " bag family4", () => net.connect({ port, host: "localhost", family: 4 }));
      add(n + " bag family6", () => net.connect({ port, host: "localhost", family: 6 }));
      add(n + " bag noauto", () => net.connect({ port, host: "localhost", autoSelectFamily: false }));
      add(n + " sock name", () => { const s = new net.Socket(); setImmediate(() => s.connect(port, "localhost")); return s; });
      add(n + " sock bag", () => { const s = new net.Socket(); setImmediate(() => s.connect({ port, host: "localhost" })); return s; });
    }
    steps.push((done) => { server.close(); done(); });
    run(0);
  }));
});
