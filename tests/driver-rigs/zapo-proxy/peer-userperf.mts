/* eslint-disable @typescript-eslint/no-explicit-any -- the fake server is loaded by path, untyped */
// The other end of zapo-userperf.ts, always on Node. It samples the client process from /proc around every step and
// prints one "PERF {json}" line; with ZAPO_PERF_DIR set it also records a perf profile per step. Otherwise the same as
// the peer of the proof: the zapo fake server, a local CONNECT proxy with Basic auth in
// front of it, the page a link preview reads, and the phone. usage: peer-userform.mts <client-command> [args...]; prints
// the normalised transcript on stdout and exits 1 when the scenario did not finish or something bypassed the proxy.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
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
const certs = mkdtempSync(join(tmpdir(), "zapo-userperf-"));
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
const SELF = "5511920387975";
const AUTH = `Basic ${Buffer.from("user:secret").toString("base64")}`;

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

// Linux only: CPU is utime+stime of /proc/<pid>/stat (all threads, 10 ms ticks), peak is VmHWM, reset between steps.
const REPS = 10;
const CUTS = 20;
const CHECKPOINTS = Array.from({ length: CUTS }, (_, i) => i + 1);
const cpuOf = (file: string, children = false): number => {
  const fields = readFileSync(file, "utf8").split(") ")[1]!.split(" ");
  const at = children ? 13 : 11;
  return (Number(fields[at]) + Number(fields[at + 1])) * 10;
};
const statusKb = (pid: number, key: string): number =>
  Number(new RegExp(`${key}:\\s+(\\d+)`).exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0);
const descriptors = (pid: number): { fds: number; sockets: number } => {
  let fds = 0;
  let sockets = 0;
  for (const name of readdirSync(`/proc/${pid}/fd`)) {
    try {
      if (readlinkSync(`/proc/${pid}/fd/${name}`).startsWith("socket:")) sockets++;
      fds++;
    } catch {
      // closed between the listing and the read
    }
  }
  return { fds, sockets };
};
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const profileDir = process.env.ZAPO_PERF_DIR ?? "";

const childrenBefore = cpuOf("/proc/self/stat", true);
const startedAt = Date.now();
const client = spawn(exe!, exeArgs, {
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...process.env,
    ZAPO_WS_URL: server.url,
    ZAPO_WS_CA_PUB: bytesToHex(server.noiseRootCa.publicKey),
    ZAPO_WS_CA_SERIAL: String(server.noiseRootCa.serial),
    ZAPO_PROXY: `http://user:secret@127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    ZAPO_LINK_URL: `http://127.0.0.1:${pagePort}/article`,
    NODE_EXTRA_CA_CERTS: caFile,
  },
});
const pid = client.pid!;
let pending = "";
client.stdout.on("data", (chunk: Buffer) => {
  pending += chunk.toString("utf8");
  for (let at = pending.indexOf("\n"); at >= 0; at = pending.indexOf("\n")) {
    const line = pending.slice(0, at);
    pending = pending.slice(at + 1);
    if (line.startsWith("app [qr] ")) qrSeen(line.slice(9));
    else if (line.startsWith("app ")) console.error(line);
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

const record = async (name: string): Promise<() => Promise<void>> => {
  if (profileDir === "") return async () => {};
  const perf = spawn("perf", ["record", "-F", "4000", "-p", String(pid), "-o", join(profileDir, `${name}.data`)], {
    stdio: "ignore",
  });
  const gone = new Promise<void>((done) => perf.on("exit", () => done()));
  await sleep(name === "startup" ? 0 : 500);
  return async () => {
    perf.kill("SIGINT");
    await gone;
  };
};

// Instructions retired by the client in one step, where the runner exposes hardware counters; undefined where it does not.
const count = async (): Promise<() => Promise<number | undefined>> => {
  if (process.env.ZAPO_PERF_STAT === undefined) return async () => undefined;
  const stat = spawn("perf", ["stat", "-x", ",", "-e", "instructions", "-p", String(pid)], { stdio: ["ignore", "ignore", "pipe"] });
  let text = "";
  stat.stderr.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
  const gone = new Promise<void>((done) => stat.on("close", () => done()));
  await sleep(200);
  return async () => {
    stat.kill("SIGINT");
    await gone;
    const value = Number(/^(\d+),/m.exec(text)?.[1]);
    return value > 0 ? value : undefined;
  };
};

const steps: Record<string, { cpuMs: number; peakKb: number; rssKb: number; instructions?: number | undefined }> = {};
const checkpoints: Record<string, { fds: number; sockets: number; timers: number; listeners: number; threads: number; rssKb: number }> = {};
let peakKb = 0;
let totalCpuMs = 0;
const step = async (name: string, work: () => Promise<void>): Promise<void> => {
  const stop = await record(name);
  peakKb = Math.max(peakKb, statusKb(pid, "VmHWM"));
  writeFileSync(`/proc/${pid}/clear_refs`, "5");
  const counted = await count();
  const before = cpuOf(`/proc/${pid}/stat`);
  await work();
  await sleep(500);
  const peak = statusKb(pid, "VmHWM");
  peakKb = Math.max(peakKb, peak);
  steps[name] = { cpuMs: cpuOf(`/proc/${pid}/stat`) - before, peakKb: peak, rssKb: statusKb(pid, "VmRSS"), instructions: await counted() };
  await stop();
};

let failed = "";
let code: number | string = "not exited";
try {
  const stopStartup = await record("startup");
  let pipeline = await within("login", nthLogin(1));
  let peer = await server.createFakePeer({ jid: `${SELF}@s.whatsapp.net` }, pipeline);
  const ask = async (text: string, send: () => Promise<void> = () => peer.sendConversation(text)): Promise<any> => {
    const reply = peer.expectMessage({ timeoutMs: 80000 });
    await send();
    const received = await within(`reply to ${text}`, reply);
    return received.message.deviceSentMessage?.message ?? received.message;
  };
  await ask("ping");
  await sleep(500);
  steps.startup = { cpuMs: cpuOf(`/proc/${pid}/stat`), peakKb: statusKb(pid, "VmHWM"), rssKb: statusKb(pid, "VmRSS") };
  await stopStartup();
  await ask("prepare");

  await step("upload", async () => {
    for (let i = 0; i < REPS; i++) {
      const sent = (await ask("upload")).documentMessage;
      if (Number(sent.fileLength) !== 5 * 1024 * 1024 + 12345) throw new Error(`uploaded ${String(sent.fileLength)}`);
    }
  });

  const gift = new Uint8Array(4 * 1024 * 1024 + 777);
  for (let i = 0; i < gift.length; i++) gift[i] = (i * 13 + (i >>> 11) + 5) & 0xff;
  const blob = await server.publishMediaBlob({ mediaType: "document", plaintext: gift });
  await step("download", async () => {
    for (let i = 0; i < REPS; i++) {
      const got = (await ask("download", () => peer.sendDocumentMessage({
        directPath: server.mediaUrl(blob.path),
        mediaKey: blob.mediaKey,
        fileSha256: blob.fileSha256,
        fileEncSha256: blob.fileEncSha256,
        fileLength: blob.fileLength,
        mimetype: "application/pdf",
        fileName: "gift.pdf",
      }))).conversation;
      if (got !== `downloaded ${gift.length}`) throw new Error(got);
    }
  });

  await step("link", async () => {
    await ask("link");
  });

  await step("cuts", async () => {
    for (let n = 1; n <= CUTS; n++) {
      cut();
      pipeline = await within(`login after cut ${n}`, nthLogin(n + 1));
      peer = await server.createFakePeer({ jid: `${SELF}@s.whatsapp.net` }, pipeline);
      await ask("after");
      if (!CHECKPOINTS.includes(n)) continue;
      await sleep(3000);
      const reply = String((await ask("resources")).conversation).split(" ");
      const timers = Number(reply[1]);
      const listeners = Number(reply[3]);
      await sleep(500);
      checkpoints[n] = { ...descriptors(pid), timers, listeners, threads: statusKb(pid, "Threads"), rssKb: statusKb(pid, "VmRSS") };
    }
  });

  totalCpuMs = cpuOf(`/proc/${pid}/stat`);
  await ask("bye");
  code = await within("exit", exited);
} catch (error) {
  if (totalCpuMs > 0 && String(error).includes("before reply to bye")) code = await exited;
  else failed = String(error);
}
client.kill();
// the reaped client's whole CPU; a profiled run has perf among its children too
const wholeCpuMs = profileDir === "" ? cpuOf("/proc/self/stat", true) - childrenBefore : totalCpuMs;
console.log(`PERF ${JSON.stringify({ steps, checkpoints, peakKb, cpuMs: wholeCpuMs, wallMs: Date.now() - startedAt, tunnels })}`);
if (failed !== "") console.log(failed);
proxy.close();
page.close();
await server.stop();
process.exit(failed === "" && code === 0 && tunnels.socket > 0 && tunnels.media > 0 ? 0 : 1);
