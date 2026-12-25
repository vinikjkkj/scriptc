// proxy.ws as undici's ProxyAgent, end to end: a local CONNECT proxy counts its tunnels, a local server completes the WebSocket upgrade, takes the
// client's first frame and answers one that is no noise handshake, which the client must react to.
import { createHash } from "node:crypto";
import { connect, createServer, type Server, type Socket } from "node:net";
import { ProxyAgent } from "undici";
import { connectOnce } from "./zapo-proxy-common.ts";

const seen = { connections: 0, upgrades: 0, clientFrames: 0, reactions: 0, tunnels: 0 };

function port(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(address !== null && typeof address === "object" ? address.port : 0);
    });
  });
}

function serveWebSocket(socket: Socket): void {
  seen.connections++;
  let head = "";
  let upgraded = false;
  let answered = false;
  let reacted = false;
  const react = (): void => {
    if (answered && !reacted) {
      reacted = true;
      seen.reactions++;
    }
  };
  socket.on("error", () => {});
  socket.on("end", react);
  socket.on("close", react);
  socket.on("data", (chunk) => {
    if (upgraded) {
      if (!answered) {
        seen.clientFrames++;
        answered = true;
        socket.write(Buffer.from([0x82, 6, 0, 0, 3, 1, 2, 3]));
      } else react();
      return;
    }
    head += chunk.toString("latin1");
    if (head.indexOf("\r\n\r\n") === -1) return;
    const key = /sec-websocket-key: *([^\r\n]+)/i.exec(head);
    if (key === null) {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1")
      .update(key[1]! + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    upgraded = true;
    seen.upgrades++;
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
  });
}

function serveConnect(client: Socket): void {
  let head = "";
  let upstream: Socket | null = null;
  client.on("error", () => {});
  client.on("data", (chunk) => {
    if (upstream !== null) {
      upstream.write(chunk);
      return;
    }
    head += chunk.toString("latin1");
    if (head.indexOf("\r\n\r\n") === -1) return;
    const line = /^CONNECT ([^ :]+):(\d+) /.exec(head);
    if (line === null) {
      console.log("proxy got a request that is no CONNECT:", head.slice(0, head.indexOf(" ")));
      client.destroy();
      return;
    }
    seen.tunnels++;
    const target = connect(Number(line[2]), line[1]!);
    upstream = target;
    target.on("error", () => client.destroy());
    target.on("data", (data) => client.write(data));
    target.on("end", () => client.end());
    client.on("end", () => target.end());
    client.on("close", () => target.destroy());
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
  });
}

function snapshot(): number[] {
  return [seen.connections, seen.upgrades, seen.clientFrames, seen.reactions];
}

async function main(): Promise<void> {
  const serverPort = await port(createServer(serveWebSocket));
  const proxyPort = await port(createServer(serveConnect));
  await connectOnce("plain", serverPort, undefined);
  const plain = snapshot();
  console.log("no proxy: reached", plain[0]! > 0, "upgraded", plain[1]! > 0, "frame", plain[2]! > 0, "reacted", plain[3]! > 0, "tunnels", seen.tunnels);
  await connectOnce("proxied", serverPort, { ws: new ProxyAgent("http://127.0.0.1:" + proxyPort) });
  const now = snapshot();
  console.log(
    "ProxyAgent: tunnelled", seen.tunnels > 0,
    "upgraded", now[1]! > plain[1]!,
    "frame", now[2]! > plain[2]!,
    "reacted", now[3]! > plain[3]!,
    "direct connections", now[0]! - plain[0]! - seen.tunnels,
  );
  process.exit(0);
}

main().catch((e) => {
  console.log("failed", (e as Error).message);
  process.exit(1);
});
