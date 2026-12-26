/* eslint-disable @typescript-eslint/no-require-imports -- the checked-dynamic lane is the .cjs program */
// Pools of 10 connections to "localhost" with the server on 127.0.0.1 only. argv: lane (typed|bag|ip) rounds. "ip" names the address, so no lookup and no ::1 attempt.
const net = require("node:net");
const lane = process.argv[2] === "bag" ? "bag" : process.argv[2] === "ip" ? "ip" : "typed";
const rounds = Number(process.argv[3] || "5");
const open = {
  typed: (port) => net.connect({ port, host: "localhost" }),
  ip: (port) => net.connect({ port, host: "127.0.0.1" }),
  bag: (port) => {
    const options = JSON.parse(JSON.stringify({ port, host: "localhost" }));
    return net.connect(options);
  },
};
const server = net.createServer((c) => c.on("error", () => {}));
server.listen(0, "127.0.0.1", () => {
  const port = server.address().port;
  let done = 0;
  let total = 0;
  const round = () => {
    if (done === rounds) {
      console.log("connected", rounds * 10);
      console.error(lane, "ms/round", (total / Math.max(rounds, 1)).toFixed(3));
      server.close();
      return;
    }
    done++;
    const started = process.hrtime.bigint();
    let up = 10;
    let left = 10;
    const sockets = [];
    for (let i = 0; i < 10; i++) {
      const s = open[lane](port);
      sockets.push(s);
      s.on("close", () => {
        if (--left === 0) round();
      });
      s.on("connect", () => {
        if (--up !== 0) return;
        total += Number(process.hrtime.bigint() - started) / 1e6;
        for (const x of sockets) x.destroy();
      });
    }
  };
  round();
});
