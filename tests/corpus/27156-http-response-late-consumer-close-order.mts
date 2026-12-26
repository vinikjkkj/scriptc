// client: a late consumer, the close order, and a response nobody listens for
import http from "node:http";
const server = http.createServer((q, s) => { s.end("payload " + q.url); });
server.listen(0, () => {
  const port = (server.address() as any).port;
  const first = http.get({ port, path: "/p" }, async (res) => {
    res.on("close", () => console.log("res close"));
    setTimeout(() => {
      console.log("late", res.complete);
      res.on("data", (d: Buffer) => console.log("data", d.toString()));
      res.on("end", () => {
        console.log("end");
        const other = http.get({ port, path: "/ignored" });
        other.on("close", () => { console.log("ignored closed"); server.close(); });
      });
    }, 20);
  });
  first.on("close", () => console.log("req close"));
});
