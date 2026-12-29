"use strict";
const net = require("node:net");
const server = net.createServer();
server.listen(0, "127.0.0.1", () => {
  console.log("first");
  server.close(() => {
    console.log("closed");
    server.listen(0, "127.0.0.1", () => {
      console.log("again");
      server.close();
    });
    console.log("asked");
  });
});
process.on("exit", () => console.log("exit"));
