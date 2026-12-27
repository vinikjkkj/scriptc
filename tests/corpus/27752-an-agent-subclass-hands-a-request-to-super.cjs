// An untyped subclass of http.Agent whose addRequest runs Node's through super: the shape http-proxy-agent uses. The
// request is queued and answered by the agent's own pool, and the next one reuses the socket.
const http = require("node:http");

class Tagged extends http.Agent {
  addRequest(req, opts) {
    console.log("add", req.path);
    super.addRequest(req, opts);
  }
}

const server = http.createServer((req, res) => res.end("ok " + req.url));
server.listen(0, "127.0.0.1", () => {
  const port = server.address().port;
  const agent = new Tagged({ keepAlive: true });
  const get = (path, next) => {
    const req = http.get({ host: "127.0.0.1", port, path, agent }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        console.log(body, req.reusedSocket);
        setTimeout(next, 10);
      });
    });
  };
  get("/a", () =>
    get("/b", () => {
      agent.destroy();
      server.close();
    }),
  );
});
