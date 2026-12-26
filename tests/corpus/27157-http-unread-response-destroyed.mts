// client: an unread response destroyed
import http from "node:http";
const server = http.createServer((q, s) => { s.end("payload"); });
server.listen(0, () => {
  const port = (server.address() as any).port;
  const req = http.get({ port, path: "/p" }, (res) => {
    res.on("end", () => console.log("never", res.statusCode));
    res.on("close", () => console.log("closed", res.statusCode));
    console.log("got", res.statusCode);
    setTimeout(() => { res.destroy(); server.close(); }, 50);
  });
  req.on("close", () => console.log("req closed"));
});
