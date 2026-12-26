// net.connect over a record known only at run time, with a lookup that answers two addresses: the second is dialled
// when the first refuses.
import * as net from "node:net";
function watch(label: string, socket: net.Socket): Promise<void> {
  return new Promise((resolve) => {
    socket.on("connect", () => { console.log(label, "connect"); });
    socket.on("data", (chunk) => { console.log(label, "data", chunk.toString()); });
    socket.on("error", (e: Error & { code?: string }) => { console.log(label, "error", e.code, e.message); });
    socket.on("close", (hadError) => { console.log(label, "close", hadError); resolve(); });
  });
}
const twoAddresses: net.LookupFunction = (hostname, options, callback) => {
  callback(null, [{ address: "::1", family: 6 }, { address: "127.0.0.1", family: 4 }]);
};
const server = net.createServer((socket) => { socket.end("plain"); });
server.listen(0, "127.0.0.1", async () => {
  const port = server.address().port;
  const rec: any = JSON.parse('{"host":"two.test","autoSelectFamily":true}');
  rec.port = port;
  rec.lookup = twoAddresses;
  await watch("record", net.connect(rec));
  server.close();
});
