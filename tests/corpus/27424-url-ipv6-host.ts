// Bracketed IPv6 hosts: parsed, compressed as WHATWG writes them, and dialled without the brackets.
import http from "node:http";

const inputs = [
  "http://[::1]:8/x",
  "http://[0:0:0:0:0:0:0:1]/",
  "http://[2001:DB8:0:0:1:0:0:1]:443/a?b#c",
  "https://user:pw@[fe80::a:0:0:b]:443/",
  "http://[::ffff:192.168.0.1]/",
  "http://[1:0:2:3:4:5:6:7]/",
  "socks5://[1::]:1080",
  "http://[::]/",
];
for (const text of inputs) {
  const u = new URL(text);
  console.log(u.hostname, u.host, u.port === "", u.href, u.origin);
}
for (const bad of ["http://[::1/", "http://[1::2::3]/", "http://[1:2:3]/", "http://[::1]x/", "http://[::256.0.0.1]/"]) {
  try {
    new URL(bad);
    console.log("accepted", bad);
  } catch (e) {
    console.log((e as Error).message);
  }
}
const server = http.createServer((q, r) => r.end(q.url));
server.listen(0, "::1", () => {
  const port = (server.address() as { port: number }).port;
  http.get(`http://[::1]:${port}/a`, (res) => {
    res.on("data", (d: Buffer) => {
      console.log(res.statusCode, d.toString());
      server.close();
    });
  });
});
