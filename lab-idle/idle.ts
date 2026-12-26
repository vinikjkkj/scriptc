import net from "node:net";
const server = net.createServer((c) => { c.on("error", () => {}); c.unref(); });
server.listen(0, "127.0.0.1", () => {
  const a: any = server.address();
  const socks: net.Socket[] = [];
  const n = Number(process.env["N"] ?? "0");
  for (let i = 0; i < n; i++) socks.push(net.connect(a.port, "127.0.0.1", () => { socks[i].unref(); }));
  server.unref();
  let ticks = 0;
  const before = process.cpuUsage();
  const t = setInterval(() => {
    if (++ticks === 1000) {
      clearInterval(t);
      const u = process.cpuUsage(before);
      console.log("ticks", ticks, "cpu_ms", Math.round((u.user + u.system) / 1000));
    }
  }, 5);
});
