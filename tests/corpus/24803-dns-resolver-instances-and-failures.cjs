"use strict";
const net = require("node:net");
const stall = (ms) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {}
};

/* One connection per case. `where` is the callback the synchronous stretch runs in: the peer writes, a 20 ms timeout is
 * armed, and the loop is held for 120 ms, so both the bytes and the deadline are waiting when it turns again. */
const run = (kind, where, next) => {
  let peer;
  let client;
  const seen = [];
  const finish = () => {
    console.log(kind, where, seen.join(","));
    client.destroy();
    peer.destroy();
    server.close(next);
  };
  const note = (what) => {
    seen.push(what);
    if (seen.length === 2) setTimeout(finish, 30);
  };
  const arm = () => {
    if (kind === "timer") setTimeout(() => note("timeout"), 20);
    else {
      client.setTimeout(20, () => {
        client.setTimeout(0);
        note("timeout");
      });
    }
    peer.write("answer");
    stall(120);
  };
  const server = net.createServer((s) => {
    peer = s;
    s.on("data", () => {});
  });
  server.listen(0, "127.0.0.1", () => {
    client = net.connect(server.address().port, "127.0.0.1");
    let first = true;
    client.on("data", (d) => {
      if (first) {
        first = false;
        if (where === "data") arm();
        else if (where === "after-await") Promise.resolve().then(arm);
        else if (where === "immediate") setImmediate(arm);
        else setTimeout(arm, 10);
        return;
      }
      note("answer");
    });
    client.on("connect", () => {
      setTimeout(() => peer.write("go"), 20);
    });
  });
};

const cases = [];
for (const kind of ["timer", "socket"]) for (const where of ["data", "after-await", "immediate", "timer"]) cases.push([kind, where]);
const step = (i) => {
  if (i < cases.length) run(cases[i][0], cases[i][1], () => step(i + 1));
};
step(0);
