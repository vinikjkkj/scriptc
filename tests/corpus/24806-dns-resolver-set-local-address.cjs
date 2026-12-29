"use strict";
const net = require("node:net");
const server = net.createServer();
server.listen(0, "127.0.0.1", () => {
  console.log("first", server.listening);
  server.close(() => {
    console.log("closed", server.listening);
    server.listen(0, "127.0.0.1", () => {
      console.log("again", server.listening);
      server.close();
    });
    console.log("asked", server.listening);
  });
});
process.on("exit", () => console.log("exit"));
