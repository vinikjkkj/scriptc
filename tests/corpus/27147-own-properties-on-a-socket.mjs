// A program's own properties on a socket: stored, read back, and absent ones undefined.
import net from "node:net";
const server = net.createServer((s) => { s.note = "srv"; console.log(s.note); s.end(); });
server.listen(0, () => {
  const c = net.connect(server.address().port);
  c.tag = 7;
  console.log(c.tag, c.other);
  c.on("data", () => {});
  c.on("close", () => server.close());
});
