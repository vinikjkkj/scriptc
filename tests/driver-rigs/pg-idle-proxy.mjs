// The wire between pg-idle's second pool and the server: :6432 forwards to :5432, and anything sent to :6433 resets every forwarded connection.
import { connect, createServer } from "node:net";

const live = new Set();
createServer((client) => {
  const server = connect(5432, "127.0.0.1");
  live.add(client);
  client.pipe(server);
  server.pipe(client);
  client.on("error", () => server.destroy());
  server.on("error", () => client.destroy());
  client.on("close", () => {
    live.delete(client);
    server.destroy();
  });
  server.on("close", () => client.destroy());
}).listen(6432, "127.0.0.1");
createServer((control) => {
  control.on("data", (d) => {
    if (String(d).startsWith("quit")) process.exit(0);
    for (const client of live) client.resetAndDestroy();
    live.clear();
    control.end("ok");
  });
}).listen(6433, "127.0.0.1");
