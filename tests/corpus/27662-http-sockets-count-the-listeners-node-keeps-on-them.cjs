// What Node itself listens for on an HTTP server's and client's socket counts in listenerCount() and in the leak
// warning.
const http = require("node:http");

const events = ["error", "close", "end", "data", "drain", "timeout", "free", "agentRemove", "resume", "pause"];
const show = (label, s) => console.log(label, events.map((e) => `${e}=${s.listenerCount(e)}`).join(" "));

const server = http.createServer((req, res) => {
  show("server during", req.socket);
  res.end("ok");
  setTimeout(() => show("server idle", req.socket), 20);
});

server.listen(0, () => {
  const agent = new http.Agent({ keepAlive: true });
  let socket;
  const req = http.get({ host: "127.0.0.1", port: server.address().port, agent }, (res) => {
    show("client at response", socket);
    for (let i = 0; i < 9; i++) socket.on("error", () => {});
    console.log("added", socket.listenerCount("error"));
    socket.on("error", () => {});
    res.resume();
    res.on("end", () => {
      setTimeout(() => {
        show("client pooled", socket);
        agent.destroy();
        server.close();
      }, 60);
    });
  });
  req.on("socket", (s) => {
    socket = s;
  });
});

// The default agent, and a request made over a dialer of the program's own.
const net = require("node:net");
const other = http.createServer((req, res) => res.end("ok"));
other.listen(0, () => {
  const port = other.address().port;
  setTimeout(() => {
    const req = http.get({ host: "127.0.0.1", port }, (res) => {
      show("default agent at response", req.socket);
      res.resume();
      res.on("end", () => {
        const own = http.get({ host: "127.0.0.1", port, createConnection: (o) => net.connect(o) }, (r) => {
          show("own dialer at response", own.socket);
          r.resume();
          r.on("end", () => {
            own.socket.destroy();
            other.close();
            setTimeout(() => process.exit(0), 50);
          });
        });
      });
    });
  }, 300);
});
