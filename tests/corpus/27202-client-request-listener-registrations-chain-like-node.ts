// ClientRequest.on/once answer the request, so registrations chain into end() (agent-base's req()).
import http from "node:http";

const server = http.createServer((q, r) => r.end("body " + q.url));
server.listen(0, () => {
  const port = (server.address() as { port: number }).port;
  const req = http.request({ host: "127.0.0.1", port, path: "/chained" });
  req
    .once("response", (res) => {
      let body = "";
      res.on("data", (d) => (body += String(d)));
      res.on("end", () => {
        console.log(res.statusCode, body);
        server.close();
      });
    })
    .on("error", (e) => console.log("error", e.message))
    .once("close", () => console.log("closed"))
    .end();
  console.log("sent");
});
