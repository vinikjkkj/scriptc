// new http.Agent(options) where the options are a value the program holds, not a literal at the construction site.
import * as http from "node:http";
let open = 0, peak = 0;
const srv = http.createServer((q, s) => { open++; peak = Math.max(peak, open); setTimeout(() => { open--; s.end("ok " + q.url); }, 40); });
const opts: http.AgentOptions = { maxSockets: 1 };
srv.listen(0, "127.0.0.1", () => {
  const port = (srv.address() as { port: number }).port;
  const agent = new http.Agent(opts);
  let left = 2;
  for (const path of ["/a", "/b"]) {
    http.get({ host: "127.0.0.1", port, path, agent }, (res) => {
      let out = "";
      res.on("data", (d: Buffer) => { out += d.toString(); });
      res.on("end", () => { console.log(out); if (--left === 0) { console.log("peak", peak, agent.maxSockets); agent.destroy(); srv.close(); } });
    });
  }
});
