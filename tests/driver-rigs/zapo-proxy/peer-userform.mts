/* eslint-disable @typescript-eslint/no-explicit-any -- the fake server is loaded by path, untyped */
// The other end of zapo-userform.ts, always on Node: the zapo fake server, a local CONNECT proxy with Basic auth in
// front of it, the page a link preview reads, and the phone. usage: peer-userform.mts <client-command> [args...]; prints
// the normalised transcript on stdout and exits 1 when the scenario did not finish or something bypassed the proxy.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [exe, ...exeArgs] = process.argv.slice(2);
const fake = resolve(process.env.ZAPO_FAKE_SERVER!);
// The media listener's own certificate names no address a client can verify through a tunnel. The rig's copy of the fake
// server gets a fresh one for localhost, which both lanes trust through NODE_EXTRA_CA_CERTS.
const certs = mkdtempSync(join(tmpdir(), "zapo-userform-"));
const caFile = join(certs, "media.pem");
const keyFile = join(certs, "media-key.pem");
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-keyout", keyFile, "-out", caFile,
  "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"], { stdio: "pipe" });
const listener = join(fake, "src/infra/WaFakeMediaHttpsServer.ts");
const pem = (name: string, file: string): [RegExp, string] => [
  new RegExp(`const ${name} = \`[^\`]+\``),
  `const ${name} = \`${readFileSync(file, "utf8").trim()}\``,
];
let source = readFileSync(listener, "utf8");
for (const [from, to] of [pem("FAKE_MEDIA_TLS_CERT_PEM", caFile), pem("FAKE_MEDIA_TLS_KEY_PEM", keyFile)]) {
  if (!from.test(source)) throw new Error(`the fake server's media certificate moved: ${from.source}`);
  source = source.replace(from, to);
}
writeFileSync(listener, source);
const load = (rel: string) => import(pathToFileURL(join(fake, "src", rel)).href);
const { FakeWaServer } = await load("api/FakeWaServer");
const { parsePairingQrString } = await load("protocol/auth/pair-device");
const { bytesToHex } = await load("transport/util");
const { WaMediaCrypto } = await load("transport/crypto");
const SELF = "5511920387975";
const AUTH = `Basic ${Buffer.from("user:secret").toString("base64")}`;
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const page = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end('<html><head><title>Userform page</title><meta property="og:title" content="Userform page">' +
    '<meta property="og:description" content="behind the proxy"></head><body>hello</body></html>');
});
await new Promise<void>((done) => page.listen(0, "127.0.0.1", done));
const pagePort = (page.address() as AddressInfo).port;

const server = await FakeWaServer.start({ host: "127.0.0.1", port: 0, path: "/ws/chat" });
const port = Number(new URL(server.url).port);

const tunnels = { socket: 0, media: 0, page: 0, refused: 0 };
const open = new Set<{ destroy: () => void }>();
const proxy = createServer((_req, res) => res.writeHead(405).end());
proxy.on("connect", (req, socket, head) => {
  socket.on("error", () => {});
  if (req.headers["proxy-authorization"] !== AUTH) {
    tunnels.refused++;
    socket.end("HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    return;
  }
  const [host, target] = String(req.url).split(":");
  if (Number(target) === port) tunnels.socket++;
  else if (Number(target) === pagePort) tunnels.page++;
  else tunnels.media++;
  const upstream = connect(Number(target), host, () => {
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  open.add(socket);
  open.add(upstream);
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});
const cut = (): void => {
  for (const end of open) end.destroy();
  open.clear();
};
await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));

let qrSeen!: (qr: string) => void;
const qr = new Promise<string>((done) => (qrSeen = done));
const logins: any[] = [];
let wake: () => void = () => {};
const nthLogin = (n: number): Promise<any> =>
  new Promise((done) => {
    const look = (): void => {
      if (logins.length >= n) done(logins[n - 1]);
      else wake = look;
    };
    look();
  });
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
  if (pipeline.clientPayload?.kind === "login") {
    logins.push(pipeline);
    wake();
  }
});

const client = spawn(exe!, exeArgs, {
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...process.env,
    ZAPO_WS_URL: server.url,
    ZAPO_WS_CA_PUB: bytesToHex(server.noiseRootCa.publicKey),
    ZAPO_WS_CA_SERIAL: String(server.noiseRootCa.serial),
    ZAPO_PROXY: `http://user:secret@127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    ZAPO_PROXY_BAD: `http://user:wrong@127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    ZAPO_LINK_URL: `http://127.0.0.1:${pagePort}/article`,
    NODE_EXTRA_CA_CERTS: caFile,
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
  let pipeline = await within("login", nthLogin(1));
  let peer = await server.createFakePeer({ jid: `${SELF}@s.whatsapp.net` }, pipeline);
  const ask = async (text: string, send: () => Promise<void> = () => peer.sendConversation(text)): Promise<any> => {
    const reply = peer.expectMessage({ timeoutMs: 80000 });
    await send();
    const received = await within(`reply to ${text}`, reply);
    return received.message.deviceSentMessage?.message ?? received.message;
  };
  phone.push(`phone got ${(await ask("ping")).conversation}`);

  const sent = (await ask("upload")).documentMessage;
  const stored = server.capturedMediaUploadSnapshot().at(-1);
  const plain = await WaMediaCrypto.decryptBytes("document", sent.mediaKey, stored.encryptedBytes);
  const bytes: Uint8Array = plain.plaintext;
  phone.push(`phone got document ${sent.fileName} ${bytes.length} ${sha(bytes)}`);

  const gift = new Uint8Array(4 * 1024 * 1024 + 777);
  for (let i = 0; i < gift.length; i++) gift[i] = (i * 13 + (i >>> 11) + 5) & 0xff;
  const blob = await server.publishMediaBlob({ mediaType: "document", plaintext: gift });
  phone.push(`phone sends document ${gift.length} ${sha(gift)}`);
  phone.push(`phone got ${(await ask("download", () => peer.sendDocumentMessage({
    directPath: server.mediaUrl(blob.path),
    mediaKey: blob.mediaKey,
    fileSha256: blob.fileSha256,
    fileEncSha256: blob.fileEncSha256,
    fileLength: blob.fileLength,
    mimetype: "application/pdf",
    fileName: "gift.pdf",
  }))).conversation}`);

  const link = (await ask("link")).extendedTextMessage;
  phone.push(`phone got link title=${link?.title} description=${link?.description}`);

  cut();
  pipeline = await within("login after the cut", nthLogin(2));
  peer = await server.createFakePeer({ jid: `${SELF}@s.whatsapp.net` }, pipeline);
  phone.push(`phone got ${(await ask("after")).conversation}`);
  phone.push(`phone got ${(await ask("bye")).conversation}`);
  code = await within("exit", exited.then((c) => c));
} catch (error) {
  // the exit itself is one of the raced promises: the last one is allowed to win
  const message = String(error);
  if (phone.some((l) => l === "phone got re: bye") && message.includes("before exit")) code = await exited;
  else failed = message;
}
client.kill();
const used = (n: number): string => (n > 0 ? "used" : "BYPASSED");
console.log([...lines, ...phone, `tunnels socket ${used(tunnels.socket)} media ${used(tunnels.media)} page ${used(tunnels.page)} refused ${used(tunnels.refused)}`, `client exit ${code}`].join("\n"));
if (failed !== "") console.log(failed);
proxy.close();
page.close();
await server.stop();
process.exit(failed === "" && code === 0 && tunnels.socket > 0 && tunnels.media > 0 && tunnels.page > 0 ? 0 : 1);
