import { WebSocket, WebSocketServer } from "ws";
const server = new WebSocketServer({ port: 0 }, () => {
  const a = server.address() as { port: number };
  const ws = new WebSocket("ws://127.0.0.1:" + a.port);
  ws.on("open", () => ws.send("hi"));
  ws.on("message", (d: any) => { console.log("got", d.toString()); ws.close(); server.close(); });
});
server.on("connection", (c: any) => c.on("message", (m: any) => c.send("echo " + m.toString())));
