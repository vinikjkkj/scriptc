import { readFileSync } from "node:fs";
import https from "node:https";

const pem = (name) => readFileSync(`tests/fixtures/server/certs/${name}.pem`);
const options = { key: pem("localhost-key"), cert: pem("localhost") };
const web = https.createServer(options, (req, res) => {
  const slow = req.url === "/slow";
  req.on("data", () => {
    if (!slow) return;
    req.pause();
    setTimeout(() => req.resume(), 1);
  });
  req.on("end", () => {
    res.writeHead(200, { "content-length": "2" });
    res.end("ok");
  });
});
web.listen(0, "127.0.0.1", () => console.log("PORT", web.address().port));
