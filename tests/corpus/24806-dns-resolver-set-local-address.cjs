"use strict";
const net = require("node:net");
const http = require("node:http");
process.on("exit", () => console.log("exit"));

/* form 1: listen again after close() */
const again = (next) => {
  const server = net.createServer();
  server.listen(0, "127.0.0.1", () => {
    console.log("close form: first");
    server.close(() => {
      console.log("close form: closed");
      server.listen(0, "127.0.0.1", () => {
        console.log("close form: again");
        server.close(next);
      });
    });
  });
};

/* form 2: listen again on the same server after a listen that failed */
const busy = (label, make, next) => {
  const holder = net.createServer();
  holder.listen(0, "127.0.0.1", () => {
    const port = holder.address().port;
    const server = make();
    let failures = 0;
    server.on("error", (e) => {
      console.log(label, "error", e.code);
      failures += 1;
      if (failures > 1) return;
      holder.close(() => {
        server.listen(port, "127.0.0.1");
      });
    });
    server.on("listening", () => {
      console.log(label, "listening", server.address().port === port);
      server.close(next);
    });
    server.listen(port, "127.0.0.1");
  });
};

busy("net", () => net.createServer(), () => busy("http", () => http.createServer(), () => again(() => console.log("done"))));
