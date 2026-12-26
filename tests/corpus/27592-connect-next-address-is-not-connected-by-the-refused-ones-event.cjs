/* eslint-disable @typescript-eslint/no-require-imports -- the checked-dynamic lane is the .cjs program */
// The first address refuses and the next one never answers: there is no 'connect', the idle timer ends it. A refused connect is reported as
// writable and readable at once; neither half may stand as the verdict of the next address's fresh socket.
const net = require("node:net");

const probe = net.createServer();
probe.listen(0, "127.0.0.1", () => {
  const port = probe.address().port;
  probe.close(() => {
    const run = (i) => {
      if (i === 3) return console.log("done");
      const options = JSON.parse(JSON.stringify({ port, host: "hole.example", autoSelectFamily: true }));
      options.lookup = (_host, _options, callback) => callback(null, [{ address: "127.0.0.1", family: 4 }, { address: "192.0.2.1", family: 4 }]);
      const socket = net.connect(options);
      socket.setTimeout(600);
      socket.on("connect", () => console.log(i, "connected", socket.remoteAddress));
      socket.on("timeout", () => {
        console.log(i, "timeout");
        socket.destroy();
      });
      socket.on("error", (error) => console.log(i, "error", error.name, error.code));
      socket.on("close", () => run(i + 1));
    };
    run(0);
  });
});
