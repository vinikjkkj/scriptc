// The other end of zapo-proxy.ts, always on Node: the zapo fake server, a local CONNECT proxy in front of it, and the
// phone that pairs the client and talks to it. usage: peer.mts <client-command> [args...]; prints the normalised
// transcript on stdout and exits 1 when the scenario did not finish or a connection bypassed the proxy.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [exe, ...exeArgs] = process.argv.slice(2);
const fake = resolve(process.env.ZAPO_FAKE_SERVER!);
const load = (rel: string) => import(pathToFileURL(join(fake, "src", rel)).href);
const { FakeWaServer } = await load("api/FakeWaServer");
const { parsePairingQrString } = await load("protocol/auth/pair-device");
const { bytesToHex } = await load("transport/util");
const SELF = "5511920387975";

const server = await FakeWaServer.start({ host: "127.0.0.1", port: 0, path: "/ws/chat" });
const port = Number(new URL(server.url).port);

let tunnels = 0;
const proxy = createServer((_req, res) => res.writeHead(405).end());
proxy.on("connect", (req, socket, head) => {
  const [host, target] = String(req.url).split(":");
  if (Number(target) === port) tunnels++;
  const upstream = connect(Number(target), host, () => {
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});
await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));

let qrSeen!: (qr: string) => void;
const qr = new Promise<string>((done) => (qrSeen = done));
let loggedIn!: (pipeline: unknown) => void;
const login = new Promise<any>((done) => (loggedIn = done));
let paired = false;
server.onAuthenticatedPipeline(async (pipeline: any) => {
  if (pipeline.clientPayload?.kind === "registration" && !paired) {
    paired = true;
    await server.runPairing(pipeline, { deviceJid: `${SELF}:63@s.whatsapp.net` }, async () => {
      const p = parsePairingQrString((await qr).trim());
      return { advSecretKey: p.advSecretKey, identityPublicKey: p.identityPublicKey };
    });
    return;
  }
  if (pipeline.clientPayload?.kind === "login") loggedIn(pipeline);
});

const client = spawn(exe!, exeArgs, {
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...process.env,
    ZAPO_WS_URL: server.url,
    ZAPO_WS_CA_PUB: bytesToHex(server.noiseRootCa.publicKey),
    ZAPO_WS_CA_SERIAL: String(server.noiseRootCa.serial),
    ZAPO_PROXY: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
  },
});
const lines: string[] = [];
let pending = "";
client.stdout.on("data", (chunk: Buffer) => {
  pending += chunk.toString("utf8");
  for (let at = pending.indexOf("\n"); at >= 0; at = pending.indexOf("\n")) {
    const raw = pending.slice(0, at);
    pending = pending.slice(at + 1);
    if (!raw.startsWith("app ")) continue;
    const line = raw.slice(4);
    if (line.startsWith("[qr] ")) {
      qrSeen(line.slice(5));
      // a second reference QR may or may not be printed before the pairing lands
      if (!lines.includes("[qr] QR")) lines.push("[qr] QR");
    } else lines.push(line);
  }
});
client.stderr.pipe(process.stderr);
const exited = new Promise<number | string>((done) => client.on("exit", (code, signal) => done(code ?? String(signal))));

const within = <T>(what: string, promise: Promise<T>): Promise<T> =>
  Promise.race([
    promise,
    exited.then((code) => Promise.reject(new Error(`the client exited (${code}) before ${what}`))),
    new Promise<never>((_, fail) => setTimeout(() => fail(new Error(`no ${what} in 90s`)), 90000).unref()),
  ]);

const phone: string[] = [];
let failed = "";
let code: number | string = "not exited";
try {
  const pipeline = await within("login", login);
  const peer = await server.createFakePeer({ jid: `${SELF}@s.whatsapp.net` }, pipeline);
  for (const text of ["ping", "bye"]) {
    const reply = peer.expectMessage({ timeoutMs: 60000 });
    await peer.sendConversation(text);
    const received = await within(`reply to ${text}`, reply);
    phone.push(`phone got ${received.message.conversation ?? received.message.deviceSentMessage?.message?.conversation}`);
  }
  code = await within("exit", exited.then((c) => c));
} catch (error) {
  // the exit itself is one of the raced promises: the last one is allowed to win
  const message = String(error);
  if (phone.length === 2 && message.includes("before exit")) code = await exited;
  else failed = message;
}
client.kill();
console.log([...lines, ...phone, `tunnels ${tunnels > 0 ? "used" : "BYPASSED"}`, `client exit ${code}`].join("\n"));
if (failed !== "") console.log(failed);
proxy.close();
await server.stop();
process.exit(failed === "" && code === 0 && tunnels > 0 ? 0 : 1);
