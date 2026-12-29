import net from "node:net";

/* Node's retry idiom: the port is busy, free it, listen again on the same server. A bounded life, so that a lost listener
 * ends the program with what it saw. */
const holder = net.createServer();
holder.listen(0, "127.0.0.1", () => {
  const address = holder.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const server = net.createServer(() => {});
  let failures = 0;
  server.on("error", (e: NodeJS.ErrnoException) => {
    console.log("error", e.code);
    failures += 1;
    if (failures === 1) holder.close(() => server.listen(port, "127.0.0.1"));
  });
  server.listen(port, "127.0.0.1", () => {
    console.log("listen callback");
  });
  setTimeout(() => {
    console.log("listening now", server.address() !== null);
    server.close();
  }, 300);
});
