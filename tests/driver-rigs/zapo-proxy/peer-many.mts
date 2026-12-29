// N complete zapo clients in one process, established chats: CPU, wakes, faults and memory in silence and at one message a
// second in total, read from outside. usage: peer-many.mts <client-command> [args...]
/* eslint-disable @typescript-eslint/no-explicit-any -- the fake server is loaded by path, untyped */
// The other end of zapo-longmy.ts: a proxy cut in every fifth round, and memory read after 6 s of silence.
// The other end of zapo-shared.ts, always on Node: the zapo fake server, a CONNECT proxy and a SOCKS5 proxy in front
// of it, and one phone per session. It samples the client's sockets and memory after every disconnect. usage: peer-shared.mts <client-command> [args...]; prints
// the normalised transcript on stdout and exits 1 when the scenario did not finish or something bypassed the proxy.
import { execFileSync, spawn } from "node:child_process";
import { readdirSync, readlinkSync } from "node:fs";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { connect, createServer as createTcpServer, Server } from "node:net";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [exe, ...exeArgs] = process.argv.slice(2);
const fake = resolve(process.env.ZAPO_FAKE_SERVER!);
// The media listener's own certificate names no address a client can verify through a tunnel. The rig's copy of the fake
// server gets a fresh one for localhost, which both lanes trust through NODE_EXTRA_CA_CERTS.
const certs = mkdtempSync(join(tmpdir(), "zapo-shared-"));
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
const SELF = 5511920387975;
const CUT_EVERY = Number(process.env.ZAPO_CUT_EVERY ?? "5");
const AUTH = `Basic ${Buffer.from("user:secret").toString("base64")}`;
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");



const [N, STORE, ARM] = [Number(process.env.MANY_N), process.env.ZAPO_STORE ?? "mysql", process.env.MANY_ARM!];
const SILENT = Number(process.env.MANY_SILENT_S ?? 60);
const PACED = Number(process.env.MANY_PACED_S ?? 60);
const statArm = process.env.MANY_STAT === "1";
const delay = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const database = "z_many";
execFileSync("mysql", ["-h127.0.0.1", "-uroot", "-pp", "-e", `DROP DATABASE IF EXISTS ${database}; CREATE DATABASE ${database}`]);
const servers: any[] = [];
for (let i = 0; i < N; i++) servers.push(await FakeWaServer.start({ host: "127.0.0.1", port: 0, path: "/ws/chat" }));
const qrs: ((qr: string) => void)[] = [];
const qrOf = Array.from({ length: N }, (_, i) => new Promise<string>((done) => (qrs[i] = done)));
const logins: ((pipeline: any) => void)[] = [];
const loginOf = Array.from({ length: N }, (_, i) => new Promise<any>((done) => (logins[i] = done)));
servers.forEach((server, who) => {
  let paired = false;
  server.onAuthenticatedPipeline(async (pipeline: any) => {
    if (pipeline.clientPayload?.kind === "registration" && !paired) {
      paired = true;
      await server.runPairing(pipeline, { deviceJid: `${SELF + who}:63@s.whatsapp.net` }, async () => {
        const p = parsePairingQrString((await qrOf[who]!).trim());
        return { advSecretKey: p.advSecretKey, identityPublicKey: p.identityPublicKey };
      });
      return;
    }
    if (pipeline.clientPayload?.kind === "login") logins[who]!(pipeline);
  });
});
const client = spawn(exe!, exeArgs, {
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    ...process.env,
    ZAPO_KIND: "bare",
    ZAPO_SESSIONS: String(N),
    ZAPO_ROUNDS: "1",
    ZAPO_DB: database,
    ...(statArm ? { SCR_TEXT_DROP_STAT: "1", SCR_HEAP_TRIM_STAT: "1", SCR_IDLE_COLLECT_STAT: "1" } : {}),
    ...Object.fromEntries(
      servers.flatMap((s, i) => [
        [`ZAPO_WS_URL_${i}`, s.url],
        [`ZAPO_WS_CA_PUB_${i}`, bytesToHex(s.noiseRootCa.publicKey)],
        [`ZAPO_WS_CA_SERIAL_${i}`, String(s.noiseRootCa.serial)],
      ]),
    ),
    NODE_EXTRA_CA_CERTS: caFile,
  },
});
let exited = "";
client.on("exit", (code, signal) => (exited = String(code ?? signal)));
let pending = "";
let opened!: () => void;
const allOpen = new Promise<void>((done) => (opened = done));
client.stdout.on("data", (chunk: Buffer) => {
  pending += chunk.toString("utf8");
  for (let at = pending.indexOf("\n"); at >= 0; at = pending.indexOf("\n")) {
    const line = pending.slice(0, at);
    pending = pending.slice(at + 1);
    const qr = /^app (\d+) \[qr\] (.*)$/.exec(line);
    if (qr !== null) qrs[Number(qr[1])]!(qr[2]!);
    if (line.startsWith("app round 0 connected")) opened();
  }
});
// what the client writes on stderr, by the first token, per window: the drops and trims of the stat arm
let kinds = new Map<string, number>();
const sample: string[] = [];
let partial = "";
let curWin = "setup";
client.stderr.on("data", (chunk: Buffer) => {
  partial += chunk.toString("utf8");
  for (let at = partial.indexOf("\n"); at >= 0; at = partial.indexOf("\n")) {
    const line = partial.slice(0, at);
    partial = partial.slice(at + 1);
    if (line.startsWith("[dropwhy]")) console.log(`DROP win=${curWin} ${line}`);
    const key = /^\[?[A-Za-z_-]+\]?/.exec(line)?.[0] ?? "other";
    if (!kinds.has(key) && sample.length < 40) sample.push(line.slice(0, 200));
    kinds.set(key, (kinds.get(key) ?? 0) + 1);
  }
});
const within = <T>(what: string, promise: Promise<T>, ms = 120000): Promise<T> =>
  Promise.race([promise, new Promise<never>((_, fail) => setTimeout(() => fail(new Error(`no ${what}; client exit ${exited}`)), ms).unref())]);

const read = () => {
  const pid = client.pid!;
  let cpuNs = 0;
  const wakes = new Map<string, number>();
  for (const task of readdirSync(`/proc/${pid}/task`)) {
    try {
      cpuNs += Number(readFileSync(`/proc/${pid}/task/${task}/schedstat`, "utf8").split(" ")[0]);
      const status = readFileSync(`/proc/${pid}/task/${task}/status`, "utf8");
      const name = /Name:\s+(.*)/.exec(status)![1]!;
      wakes.set(name, (wakes.get(name) ?? 0) + Number(/\nvoluntary_ctxt_switches:\s+(\d+)/.exec(status)![1]));
    } catch {
      // a thread that left
    }
  }
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const status = readFileSync(`/proc/${pid}/status`, "utf8");
  return {
    cpuNs,
    wakes,
    tickMs: (Number(fields[11]) + Number(fields[12])) * 10,
    minflt: Number(fields[7]),
    rss: Number(/VmRSS:\s+(\d+)/.exec(status)![1]),
    peak: Number(/VmHWM:\s+(\d+)/.exec(status)![1]),
    anon: Number(/Anonymous:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"))![1]),
    threads: readdirSync(`/proc/${pid}/task`).length,
  };
};
const window_ = async (name: string, seconds: number, work: () => Promise<number>): Promise<void> => {
  writeFileSync(`/proc/${client.pid}/clear_refs`, "5"); // the peak of this window alone
  kinds = new Map();
  curWin = name;
  const a = read();
  const started = Date.now();
  let strace: ReturnType<typeof spawn> | null = null;
  let perf: ReturnType<typeof spawn> | null = null;
  const tool = statArm ? process.env.MANY_TOOL : undefined;
  if (tool === "strace") strace = spawn("sudo", ["strace", "-f", "-c", "-p", String(client.pid), "-o", `${process.env.MANY_OUT}.${name}.strace`], { stdio: "inherit" });
  if (tool === "perf") perf = spawn("sudo", ["perf", "record", "-F", "4999", "-g", "-p", String(client.pid), "-o", `${process.env.MANY_OUT}.${name}.perf`], { stdio: "inherit" });
  const rssSeen: number[] = [];
  const watch = setInterval(() => rssSeen.push(read().rss), 2000);
  const messages = await work();
  await delay(Math.max(0, seconds * 1000 - (Date.now() - started)));
  clearInterval(watch);
  const b = read();
  for (const probe of [strace, perf]) {
    if (probe === null) continue;
    const gone = new Promise((done) => probe.on("exit", done));
    execFileSync("sudo", ["kill", "-INT", String(probe.pid)]);
    await gone;
  }
  const took = (Date.now() - started) / 1000;
  const woke = [...b.wakes].map(([k, v]) => `${k}=${((v - (a.wakes.get(k) ?? 0)) / took).toFixed(1)}`).join(",");
  const mid = rssSeen.sort((x, y) => x - y)[rssSeen.length >> 1] ?? -1;
  console.log(`WIN arm=${ARM} store=${STORE} n=${N} ${name} s=${took.toFixed(1)} msgs=${messages} cpuMs=${((b.cpuNs - a.cpuNs) / 1e6).toFixed(1)} tickMs=${b.tickMs - a.tickMs} minflt=${b.minflt - a.minflt} rssKB=${b.rss} rssMidKB=${mid} anonKB=${b.anon} peakKB=${b.peak} threads=${b.threads} wakesPerS=${woke}`);
  if (statArm) console.log(`STAT arm=${ARM} store=${STORE} n=${N} ${name} ${[...kinds].map(([k, v]) => `${k}=${v}`).join(" ")}`);
};

try {
  await within("sessions open", allOpen, 240000);
  const peers: any[] = [];
  for (let i = 0; i < N; i++) {
    const pipeline = await within(`login ${i}`, loginOf[i]!);
    peers.push(await servers[i]!.createFakePeer({ jid: `${SELF + i}@s.whatsapp.net` }, pipeline));
  }
  const ask = async (i: number, text: string): Promise<void> => {
    const reply = peers[i].expectMessage({ timeoutMs: 80000 });
    await peers[i].sendConversation(text);
    const received: any = await within(`reply ${i} to ${text}`, reply);
    const message = received.message.deviceSentMessage?.message ?? received.message;
    if (message.conversation !== `re: ${text}`) throw new Error(`wrong reply ${message.conversation} to ${text}`);
  };
  for (let k = 0; k < 3; k++) await Promise.all(peers.map((_, i) => ask(i, `warm${k}`)));
  await delay(5000);
  if (SILENT > 0) await window_("silent", SILENT, async () => 0);
  await window_("paced", PACED, async () => {
    const asked: Promise<void>[] = [];
    const from = Date.now();
    for (let k = 0; k < PACED; k++) {
      await delay(Math.max(0, from + k * 1000 - Date.now()));
      asked.push(ask(k % N, `p${k}`));
    }
    await Promise.all(asked);
    return PACED;
  });
  await window_("after", Number(process.env.MANY_AFTER_S ?? 10), async () => 0);
  console.log(`DONE arm=${ARM} store=${STORE} n=${N}`);
} catch (error) {
  console.log(`FAILED arm=${ARM} store=${STORE} n=${N} ${String(error)}`);
  process.exitCode = 1;
}
for (const line of statArm ? sample : sample.slice(0, 3)) console.log(`STDERR ${line}`);
client.kill();
for (const s of servers) await s.stop();
process.exit(process.exitCode ?? 0);
