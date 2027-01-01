"use strict";
// removeListener / off / removeAllListeners on a socket held in a dyn field (mysql2 tears its connection down with removeAllListeners).
const Net = require("net");
const events = [];
const holder = {};
// No step waits on a clock: the client removes its listeners after the first answer reached them, and only then asks for "b".
const server = Net.createServer((sock) => {
  sock.on("data", (d) => {
    if (d.toString() === "x") { const until = Date.now() + 30; while (Date.now() < until) {} sock.write("a" + d.toString()); }
    else { sock.write("b"); sock.end(); }
  });
});
server.listen(0, "127.0.0.1", () => {
  holder.stream = Net.connect(server.address().port, "127.0.0.1");
  const first = (d) => events.push("first:" + d.toString());
  const second = (d) => events.push("second:" + d.toString());
  const third = (d) => {
    events.push("third:" + d.toString());
    setImmediate(() => {
      holder.stream.removeAllListeners("data");
      // "b" reaches this listener alone: it arrived, and the removed ones got nothing.
      holder.stream.on("data", (later) => events.push("later:" + later.toString()));
      holder.stream.write("y");
    });
  };
  holder.stream.on("data", first);
  holder.stream.on("data", second);
  holder.stream.on("data", third);
  holder.stream.off("data", second);
  holder.stream.removeListener("data", (d) => events.push("never"));
  holder.stream.on("close", () => {
    events.push("close");
    server.close();
    holder.s2 = Net.connect(1, "127.0.0.1");
    holder.s2.on("error", () => events.push("s2-error-removed-should-not-run"));
    holder.s2.on("close", () => events.push("s2-close-removed-should-not-run"));
    holder.s2.removeAllListeners();
    holder.s2.on("error", (e) => events.push("s2-error:" + e.code));
    holder.s2.on("close", () => { events.push("s2-close"); console.log(events.join("|")); if (!events.includes("first:ax")) process.exitCode = 1; });
  });
  holder.stream.write("x");
});
