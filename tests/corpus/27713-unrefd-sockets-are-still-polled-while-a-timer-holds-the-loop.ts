// unref() takes a handle out of the loop's liveness, not out of its polling: while a timer holds the loop an
// unref'd socket still reads and sees the peer's end, and an unref'd server still accepts.
import net from "node:net";

const seen: string[] = [];
const server = net.createServer((conn) => {
  conn.unref();
  conn.end("bye");
});

server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  server.unref();
  const client = net.connect(port, "127.0.0.1", () => {
    client.on("data", (chunk) => seen.push(`data ${chunk.toString()}`));
    client.on("end", () => seen.push("end"));
    client.on("close", () => seen.push("close"));
    client.unref();
    setTimeout(() => console.log(seen.join(", ")), 300);
  });
});
