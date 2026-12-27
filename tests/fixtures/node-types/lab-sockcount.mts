import * as http from "node:http";

const mode = process.env.LAB_MODE ?? "none";
const server = http.createServer((_q, r) => {
  r.setHeader("connection", "close");
  r.end("ok");
});
server.listen(0, () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  let i = 0;
  const one = (): void => {
    if (i++ === 200) {
      setTimeout(() => {
        console.error("CHECK");
        server.close();
      }, 1500);
      return;
    }
    const req = http.request({ host: "127.0.0.1", port, agent: false }, (res) => {
      res.on("data", () => {});
      res.on("end", () => setTimeout(one, 0));
    });
    req.on("socket", (s) => {
      if (mode === "socket") s.once("error", () => s.destroy());
      if (mode === "req") {
        s.once("error", () => {
          req.destroy();
          s.destroy();
        });
      }
    });
    req.end();
  };
  one();
});
