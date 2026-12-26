import { createServer } from "https";
import { WebSocket, WebSocketServer } from "ws";

// The two ends of a ws connection as separate processes, so the compiled program can face Node on either side:
//   ws-peer.ts server                          prints "ports <plain> <small> <secure>" and serves until a client says "stop"
//   ws-peer.ts client <plain> <small> <secure>
// Every line printed is independent of timing.
const CERT = `-----BEGIN CERTIFICATE-----
MIIB0jCCAXigAwIBAgIUQ5nO7P8omev2Wtrf+4VkXVcHca8wCgYIKoZIzj0EAwIw
GzEZMBcGA1UEAwwQdHNuYXRpdmUgdGVzdCBDQTAgFw0yNjA3MTYyMDM3MDhaGA8y
MTI2MDYyMjIwMzcwOFowFDESMBAGA1UEAwwJbG9jYWxob3N0MFkwEwYHKoZIzj0C
AQYIKoZIzj0DAQcDQgAE+Q5kA/xmP5NAsE5Iry7b3M6+2R+EDlMjYYAfGy8tY+Bm
1NbM/MS8rX5FWa5axU0LtFgID7zztcQs9kF18ACXrKOBnjCBmzAJBgNVHRMEAjAA
MAsGA1UdDwQEAwIFoDATBgNVHSUEDDAKBggrBgEFBQcDATAsBgNVHREEJTAjggls
b2NhbGhvc3SHBH8AAAGHEAAAAAAAAAAAAAAAAAAAAAEwHQYDVR0OBBYEFEd3Olw5
l3MYObGKBheMvKX+obJeMB8GA1UdIwQYMBaAFPshJbeBgppdQm5lhrY6sPogFlsF
MAoGCCqGSM49BAMCA0gAMEUCIQCP7PdVl7Ypk341DahJ0clD8EyY20r3s2qgXI+l
56OBTwIga88H3XE/9nagiF1pNHG6LtP6cnykORufpW8/KKi9hm8=
-----END CERTIFICATE-----`;
const KEY = `-----BEGIN EC PRIVATE KEY-----
MHcCAQEEIBRbyFqnFoJ1Ptp+e85J1kZdfXOgZC3AVhuknG4vCdFHoAoGCCqGSM49
AwEHoUQDQgAE+Q5kA/xmP5NAsE5Iry7b3M6+2R+EDlMjYYAfGy8tY+Bm1NbM/MS8
rX5FWa5axU0LtFgID7zztcQs9kF18ACXrA==
-----END EC PRIVATE KEY-----`;

function describe(data: any, isBinary: boolean): string {
  const b = data as Buffer;
  let sum = 0;
  for (let i = 0; i < b.length; i++) sum = (sum + b[i]! * ((i % 7) + 1)) % 1000003;
  return (isBinary ? "binary " : "text ") + b.length + " " + sum + (b.length <= 20 && !isBinary ? " " + b.toString() : "");
}

function listening(server: any): Promise<number> {
  return new Promise((resolve) => server.on("listening", () => {
    const a = server.address() as { port: number };
    resolve(a.port);
  }));
}

async function serve(): Promise<void> {
  const plain = new WebSocketServer({ port: 0, perMessageDeflate: true });
  const small = new WebSocketServer({ port: 0, maxPayload: 1024 });
  const https = createServer({ cert: CERT, key: KEY }, (_req, res) => res.end());
  const secure = new WebSocketServer({ server: https });
  const stop = (): void => {
    plain.close();
    small.close();
    secure.close();
    https.close();
  };
  plain.on("connection", (c: any) => {
    c.on("message", (m: any, isBinary: boolean) => {
      const text = isBinary ? "" : (m as Buffer).toString();
      if (text === "ping me") c.ping("from server");
      else if (text === "fragments") {
        c.send("ab", { fin: false });
        c.send("cd", { fin: false });
        c.send("ef", { fin: true });
      } else if (text === "drop me") c.terminate();
      else if (text === "stop") {
        c.close(1000, "stopping");
        stop();
      } else c.send(m, { binary: isBinary });
    });
    c.on("ping", (d: Buffer) => console.log("server ping", d.toString()));
    c.on("pong", (d: Buffer) => {
      console.log("server pong", d.toString());
      c.send("ponged");
    });
    c.on("close", (code: number, reason: Buffer) => console.log("server closed", code, reason.toString()));
  });
  small.on("connection", (c: any) => {
    c.on("message", (m: any, isBinary: boolean) => console.log("small got", describe(m, isBinary)));
    c.on("error", (e: Error) => console.log("small error", e.message));
    c.on("close", (code: number) => console.log("small closed", code));
  });
  secure.on("connection", (c: any) => {
    c.on("message", (m: any, isBinary: boolean) => c.send(m, { binary: isBinary }));
    c.on("close", (code: number, reason: Buffer) => console.log("secure closed", code, reason.toString()));
  });
  const ports = [listening(plain), listening(small)];
  https.listen(0, () => {
    Promise.all(ports).then((p) => {
      const a: any = https.address();
      console.log("ports", p[0], p[1], a.port);
    });
  });
}

// Runs one connection to its close, printing what arrives.
function session(address: string, options: any, open: (ws: any) => void, message: (ws: any, data: any, isBinary: boolean) => void): Promise<void> {
  return new Promise((resolve) => {
    const ws = new WebSocket(address, options);
    ws.on("open", () => open(ws));
    ws.on("message", (d: any, isBinary: boolean) => message(ws, d, isBinary));
    ws.on("ping", (d: Buffer) => console.log("client ping", d.toString()));
    ws.on("pong", (d: Buffer) => console.log("client pong", d.toString()));
    ws.on("error", (e: Error) => console.log("client error", e.message));
    ws.on("close", (code: number, reason: Buffer) => {
      console.log("client closed", code, reason.toString());
      resolve();
    });
  });
}

async function client(plain: string, small: string, secure: string): Promise<void> {
  const inputs: (string | Buffer)[] = ["hi", "", "\u00e9\u4e2d", Buffer.from([0, 1, 2, 255]), "x".repeat(200), "y".repeat(70000), Buffer.alloc(200000, 7)];
  for (const deflate of [false, true]) {
    console.log("case messages deflate=" + deflate);
    let got = 0;
    await session("ws://127.0.0.1:" + plain, { perMessageDeflate: deflate }, (ws) => {
      console.log("extensions", ws.extensions.split(";")[0]);
      for (const i of inputs) ws.send(i);
    }, (ws, d, isBinary) => {
      console.log("got", describe(d, isBinary));
      if (++got === inputs.length) ws.close(1000, "bye");
    });
  }
  console.log("case fragments");
  await session("ws://127.0.0.1:" + plain, {}, (ws) => {
    ws.send("fragments");
  }, (ws, d, isBinary) => {
    console.log("got", describe(d, isBinary));
    ws.close(3000, "done");
  });
  console.log("case ping pong");
  await session("ws://127.0.0.1:" + plain, {}, (ws) => {
    ws.ping("from client");
    ws.send("ping me");
  }, (ws, d, isBinary) => {
    console.log("got", describe(d, isBinary));
    ws.close(4001, "\u00e9");
  });
  console.log("case dropped socket");
  await session("ws://127.0.0.1:" + plain, {}, (ws) => ws.send("drop me"), () => {});
  console.log("case oversized frame");
  await session("ws://127.0.0.1:" + small, {}, (ws) => ws.send("z".repeat(5000)), () => {});
  console.log("case wss");
  await session("wss://127.0.0.1:" + secure, { rejectUnauthorized: false }, (ws) => {
    ws.send("over tls");
  }, (ws, d, isBinary) => {
    console.log("got", describe(d, isBinary));
    ws.close(1000, "tls");
  });
  console.log("case stop");
  await session("ws://127.0.0.1:" + plain, {}, (ws) => ws.send("stop"), () => {});
  console.log("end");
}

if (process.argv[2] === "server") serve();
else client(process.argv[3]!, process.argv[4]!, process.argv[5]!);
