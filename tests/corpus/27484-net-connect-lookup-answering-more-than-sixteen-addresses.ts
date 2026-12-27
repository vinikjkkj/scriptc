/* eslint-disable @typescript-eslint/no-explicit-any -- the error shape is what the row is about */
// A lookup's answer is dialled whole, however long it is: the only address that listens is the twentieth, and a
// dial that every one of eighteen addresses refuses carries all eighteen errors.
import * as net from "node:net";
function answering(last: string, refusing: number): net.LookupFunction {
  const list: { address: string; family: number }[] = [];
  for (let i = 0; i < refusing; i++) list.push({ address: "127.0.0." + String(i + 2), family: 4 });
  if (last !== "") list.push({ address: last, family: 4 });
  return (hostname, options, callback) => {
    callback(null, list);
  };
}
function watch(label: string, socket: net.Socket): Promise<void> {
  return new Promise((resolve) => {
    socket.on("connect", () => { console.log(label, "connect"); });
    socket.on("data", (chunk) => { console.log(label, "data", chunk.toString()); });
    socket.on("error", (e: any) => { console.log(label, "error", e.name, Array.isArray(e.errors) ? e.errors.length : 1); });
    socket.on("close", (hadError) => { console.log(label, "close", hadError); resolve(); });
  });
}
function dial(port: number, lookup: net.LookupFunction): net.Socket {
  const rec: any = JSON.parse('{"host":"many.test","autoSelectFamily":true}');
  rec.port = port;
  rec.lookup = lookup;
  return net.connect(rec);
}
const server = net.createServer((socket) => { socket.end("plain"); });
server.listen(0, "127.0.0.1", async () => {
  const port = server.address().port;
  await watch("twentieth", dial(port, answering("127.0.0.1", 19)));
  server.close(async () => {
    await watch("eighteen refused", dial(port, answering("", 18)));
  });
});
