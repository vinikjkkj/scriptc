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


// Who reaches a fake server: every accepted connection, and the ports the proxies dial from. One that no proxy dialed
// went round the proxy.
const accepted: number[] = [];
const incoming = new Set<any>();
const dialed = new Set<number>();
const proxies = new Set<Server>();
const emit = Server.prototype.emit;
Server.prototype.emit = function (this: Server, event: string | symbol, ...args: any[]): boolean {
  if (event === "connection" && !proxies.has(this)) {
    accepted.push(args[0].remotePort);
    const socket = args[0];
    incoming.add(socket);
    socket.once("close", () => incoming.delete(socket));
  }
  return emit.call(this, event, ...args);
};

// The fake server holds one account's keys: a session gets a server of its own.
let socketPorts = new Set<number>();

let tunnels = { socket: 0, media: 0 };
// A dead proxy, for the media alone or for everything: a refused CONNECT is counted, and the client has no other way out.
let dead: "none" | "media" | "all" = "none";
const refused = { socket: 0, media: 0 };
const refuses = (target: number): boolean => {
  const media = !socketPorts.has(target);
  if (dead === "none" || (dead === "media" && !media)) return false;
  refused[media ? "media" : "socket"]++;
  return true;
};
const open = new Set<any>();
// How the client's side of each tunnel ends: a FIN ('end' here), or an error (ECONNRESET is an RST).
const ends = { fin: 0, errors: {} as Record<string, number> };
const finned = new Set<any>();
const count = (target: number): void => {
  if (socketPorts.has(target)) tunnels.socket++;
  else tunnels.media++;
};
const join_ = (socket: any, upstream: any): void => {
  dialed.add(upstream.localPort);
  open.add(socket);
  socket.on("end", () => {
    ends.fin++;
    finned.add(socket);
  });
  socket.on("error", (error: any) => (ends.errors[error.code] = (ends.errors[error.code] ?? 0) + 1));
  socket.on("close", () => open.delete(socket));
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
  upstream.pipe(socket);
  socket.pipe(upstream);
};
const proxy = createServer((_req, res) => res.writeHead(405).end());
proxy.on("connect", (req, socket, head) => {
  socket.on("error", () => {});
  if (req.headers["proxy-authorization"] !== AUTH) {
    socket.end("HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    return;
  }
  const [host, target] = String(req.url).split(":");
  if (refuses(Number(target))) {
    socket.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    return;
  }
  count(Number(target));
  const upstream = connect(Number(target), host, () => {
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    upstream.write(head);
    join_(socket, upstream);
  });
});
proxies.add(proxy);
await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));

// SOCKS5, no authentication, CONNECT only
const socks = createTcpServer((socket) => {
  socket.on("error", () => {});
  let buffer = Buffer.alloc(0);
  let greeted = false;
  const read = (chunk: Buffer): void => {
    buffer = Buffer.concat([buffer, chunk]);
    if (!greeted) {
      if (buffer.length < 2 || buffer.length < 2 + buffer[1]!) return;
      buffer = buffer.subarray(2 + buffer[1]!);
      greeted = true;
      socket.write(Buffer.from([5, 0]));
    }
    if (buffer.length < 7) return;
    const type = buffer[3];
    const length = type === 1 ? 4 : type === 4 ? 16 : buffer[4]! + 1;
    if (buffer.length < 4 + length + 2) return;
    const host = type === 3 ? buffer.subarray(5, 4 + length).toString() : type === 1 ? [...buffer.subarray(4, 8)].join(".") : "::1";
    const target = buffer.readUInt16BE(4 + length);
    const rest = buffer.subarray(4 + length + 2);
    socket.off("data", read);
    socket.pause();
    if (refuses(target)) {
      socket.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0]));
      return;
    }
    count(target);
    const upstream = connect(target, host, () => {
      socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
      if (rest.length > 0) upstream.write(rest);
      join_(socket, upstream);
      socket.resume();
    });
    upstream.on("error", () => socket.destroy());
  };
  socket.on("data", read);
});
proxies.add(socks);
await new Promise<void>((done) => socks.listen(0, "127.0.0.1", done));

const out: string[] = [];
let failures = 0;
for (const kind of (process.env.ZAPO_KINDS ?? "https socks bare").split(" ")) {
  // ZAPO_CASES="sessions:mediaKB ..." is the leak hunt: those cases alone, sampled by the heap map after every round.
  const asked = process.env.ZAPO_CASES?.split(" ").map((c) => c.split(":").map(Number));
  const cases = asked?.map(([n, kb]) => [n, false, kb] as const)
    ?? ([[2, false], [5, false], ...(kind === "bare" ? [] : [[2, true]])] as [number, boolean][]).map(([n, d]) => [n, d, 0] as const);
  for (const [sessions, dies, mediaKb] of cases) {
    const rounds = dies ? 1 : Number(process.env.ZAPO_ROUNDS ?? 6);
    const label = `${kind} x${sessions}${dies ? " dead proxy" : ""}${mediaKb > 0 ? ` media ${mediaKb}K` : ""}`;
    const census = process.env.ZAPO_HS_DIR;
    dead = "none";
    refused.socket = refused.media = 0;
    tunnels = { socket: 0, media: 0 };
    let round = 0;
    let asked = 0;
    ends.fin = 0;
    ends.errors = {};
    finned.clear();
    accepted.length = 0;
    dialed.clear();
    const servers: any[] = [];
    for (let i = 0; i < sessions; i++) {
      servers.push(await FakeWaServer.start({ host: "127.0.0.1", port: 0, path: "/ws/chat" }));
    }
    socketPorts = new Set(servers.map((s) => Number(new URL(s.url).port)));
    const qrs: ((qr: string) => void)[] = [];
    const qrOf = Array.from({ length: sessions }, (_, i) => new Promise<string>((done) => (qrs[i] = done)));
    const database = `z_${kind}`;
    execFileSync("mysql", ["-h127.0.0.1", "-uroot", "-pp", "-e", `DROP DATABASE IF EXISTS ${database}; CREATE DATABASE ${database}`]);
    const got: number[] = servers.map(() => 0);
    const logins: any[][] = servers.map(() => []);
    const wake: (() => void)[] = servers.map(() => () => {});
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
        if (pipeline.clientPayload?.kind === "login") {
          logins[who]!.push(pipeline);
          wake[who]!();
        }
      });
    });
    // only the Node arm has a handler for the signal: it would end a compiled client that no heap map watches
    const nodeProbe = process.env.ZAPO_HEAP_PROBE === "1" && exe === "node";
    const client = spawn(exe!, exeArgs, {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        ZAPO_KIND: kind,
        ...(process.env.ZAPO_MI_SO !== undefined && exe !== "node" ? { LD_PRELOAD: process.env.ZAPO_MI_SO, MI_OUT: `${process.env.ZAPO_MI_SO}.out` } : {}),
        ZAPO_DB: database,
        ZAPO_SESSIONS: String(sessions),
        ZAPO_ROUNDS: String(rounds),
        ...(mediaKb > 0 ? { ZAPO_MEDIA_KB: String(mediaKb) } : {}),
        ...(census !== undefined
          ? { LD_PRELOAD: `${census}/heapsite.so`, HS_ONLY: exe!.split("/").pop(), HS_OUT: `${census}/${kind}-${sessions}-${mediaKb}.hs`, SCR_CYCLE_ARENA: process.env.ZAPO_HS_ARENA ?? "0" }
          : {}),
        ...Object.fromEntries(
          servers.flatMap((s, i) => [
            [`ZAPO_WS_URL_${i}`, s.url],
            [`ZAPO_WS_CA_PUB_${i}`, bytesToHex(s.noiseRootCa.publicKey)],
            [`ZAPO_WS_CA_SERIAL_${i}`, String(s.noiseRootCa.serial)],
          ]),
        ),
        ZAPO_PROXY: `http://user:secret@127.0.0.1:${(proxy.address() as AddressInfo).port}`,
        ZAPO_SOCKS: `socks5://127.0.0.1:${(socks.address() as AddressInfo).port}`,
        NODE_EXTRA_CA_CERTS: caFile,
        ...(nodeProbe ? { NODE_OPTIONS: `--import=${new URL("./heapprobe.mjs", import.meta.url).href}` } : {}),
      },
    });
    const said: string[][] = Array.from({ length: sessions }, () => []);
    const phone: string[][] = Array.from({ length: sessions }, () => []);
    const rest: string[] = [];
    const samples: { sockets: number; rss: number; tunnels: number; halfClosed: number; connects: number }[] = [];
    let waiting: { line: string; done: () => void }[] = [];
    const seen = new Set<string>();
    const appLine = (line: string): Promise<void> =>
      new Promise((done) => {
        if (seen.has(line)) done();
        else waiting.push({ line, done });
      });
    let pending = "";
    client.stdout.on("data", (chunk: Buffer) => {
      pending += chunk.toString("utf8");
      for (let at = pending.indexOf("\n"); at >= 0; at = pending.indexOf("\n")) {
        const raw = pending.slice(0, at);
        pending = pending.slice(at + 1);
        if (!raw.startsWith("app ")) continue;
        const line = raw.slice(4);
        const own = /^(\d+) (.*)$/.exec(line);
        const qr = own === null ? null : /^\[qr\] (.*)$/.exec(own[2]!);
        if (qr !== null) qrs[Number(own![1])]!(qr[1]!);
        else if (own !== null) said[Number(own[1])]!.push(own[2]!);
        else rest.push(line);
        seen.add(line);
        for (const w of waiting.filter((w) => w.line === line)) w.done();
        waiting = waiting.filter((w) => w.line !== line);
      }
    });
    let noise = 0;
    client.stderr.on("data", (chunk: Buffer) => (noise += chunk.toString("utf8").split("\n").length - 1));
    client.stderr.pipe(process.stderr);
    const exited = new Promise<number | string>((done) => client.on("exit", (code, signal) => done(code ?? String(signal))));
    const within = <T>(what: string, promise: Promise<T>): Promise<T> =>
      Promise.race([
        promise,
        exited.then((code) => Promise.reject(new Error(`the client exited (${code}) before ${what}`))),
        new Promise<never>((_, fail) => setTimeout(() => fail(new Error(`no ${what} in 90s`)), 90000).unref()),
      ]);
    const nthLogin = (who: number, n: number): Promise<any> =>
      new Promise((done) => {
        const look = (): void => {
          if (logins[who]!.length >= n) done(logins[who]![n - 1]);
          else wake[who] = look;
        };
        look();
      });
    let code: number | string = "not exited";
    const phase = async (name: string): Promise<void> => {
      if (process.env.ZAPO_LONG === "1") return;
      await new Promise<void>((done) => setTimeout(done, 300));
      let ticks = -1;
      try {
        const stat = readFileSync(`/proc/${client.pid}/stat`, "utf8");
        const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
        ticks = Number(fields[11]) + Number(fields[12]);
      } catch {
        // not Linux
      }
      const counters = execFileSync("mysql", ["-h127.0.0.1", "-uroot", "-pp", "-N", "-B", "-e",
        "SHOW GLOBAL STATUS WHERE Variable_name IN ('Com_select','Com_insert','Com_update','Com_delete','Com_stmt_execute','Questions')"], { stdio: ["ignore", "pipe", "ignore"] })
        .toString().trim().split("\n").map((l) => l.replace("\t", "=")).join(" ");
      console.error(`PHASE round=${round + 1} ${name} cpuMs=${ticks * 10} ${counters}`);
    };
    let perf: ReturnType<typeof spawn> | null = null;
    // resident memory by class, from outside, with malloc's own figures when the probe is loaded
    const smaps = (): { head: string; path: string; size: number; rss: number }[] => {
      const found: { head: string; path: string; size: number; rss: number }[] = [];
      for (const line of readFileSync(`/proc/${client.pid}/smaps`, "utf8").split("\n")) {
        const head = /^([0-9a-f]+)-([0-9a-f]+) (\S+) \S+ \S+ \S+\s*(.*)$/.exec(line);
        if (head !== null) {
          found.push({ head: `${head[1]} ${head[3]}`, path: head[4]!, size: (parseInt(head[2]!, 16) - parseInt(head[1]!, 16)) / 1024, rss: 0 });
          continue;
        }
        const rss = /^Rss:\s+(\d+)/.exec(line);
        if (rss !== null) found[found.length - 1]!.rss = Number(rss[1]);
      }
      return found;
    };
    const classes = async (at: string): Promise<void> => {
      let malloc = "";
      if (process.env.ZAPO_MI_SO !== undefined && exe !== "node") {
        client.kill("SIGUSR2");
        await new Promise<void>((done) => setTimeout(done, 300));
        malloc = readFileSync(`${process.env.ZAPO_MI_SO}.out`, "utf8").trim();
      }
      const sum = { heap: 0, anonBig: 0, anonSmall: 0, file: 0, stack: 0 };
      for (const m of smaps()) {
        const kind = m.path === "[heap]" ? "heap" : m.path.startsWith("[stack") ? "stack" : m.path.startsWith("/") ? "file" : m.size >= 1024 ? "anonBig" : "anonSmall";
        sum[kind] += m.rss;
      }
      const anon = /Anonymous:\s+(\d+)/.exec(readFileSync(`/proc/${client.pid}/smaps_rollup`, "utf8"))?.[1];
      console.error(`CLASS ${at} anonKB=${anon} heapKB=${sum.heap} anonBigKB=${sum.anonBig} anonSmallKB=${sum.anonSmall} fileKB=${sum.file} stackKB=${sum.stack} ${malloc}`);
    };
    const maps = (round: number): void => {
      for (const m of smaps()) if (m.rss >= 64 && !m.path.startsWith("/")) console.error(`MAP r=${round} ${m.head} sizeKB=${m.size} rssKB=${m.rss} ${m.path}`);
    };
    // the control: one peer identity for all rounds, moved to the new connection
    const same = process.env.ZAPO_SAME_PEER === "1";
    const kept: any[] = [];
    let failed = "";
    try {
      for (; round < rounds; round++) {
        await within(`round ${round} connected`, appLine(`round ${round} connected ${sessions}`));
        if (process.env.ZAPO_PERF_OUT !== undefined && round === 4) {
          perf = spawn("perf", ["record", "-F", "1999", "--call-graph=dwarf,16384", "-p", String(client.pid), "-o", process.env.ZAPO_PERF_OUT], { stdio: ["ignore", "inherit", "inherit"] });
        }
        await phase("connect");
        if (dies) {
          const session = async (i: number, login: number) => {
            const server = servers[i]!;
            const pipeline = await within(`login ${i}`, nthLogin(i, login));
            let peer: any = same ? kept[i] : undefined;
            if (peer === undefined) {
              peer = await server.createFakePeer({ jid: `${SELF + i}@s.whatsapp.net` }, pipeline);
              kept[i] = peer;
            } else {
              const session = server.sessionFor(pipeline);
              peer.deps = server.buildFakePeerDeps(pipeline, session);
              session.registries.registerPeer(peer);
            }
            const ask = async (text: string, send: () => Promise<void> = () => peer.sendConversation(text)): Promise<any> => {
              const reply = peer.expectMessage({ timeoutMs: 80000 });
              await send();
              const received = await within(`reply ${i} to ${text}`, reply);
              return received.message.deviceSentMessage?.message ?? received.message;
            };
            return { peer, ask };
          };
          const live = [];
          for (let i = 0; i < sessions; i++) {
            live.push(await session(i, 1));
            phone[i]!.push(`phone got ${(await live[i]!.ask("ping")).conversation}`);
          }
          dead = "media";
          for (let i = 0; i < sessions; i++) {
            const { peer, ask } = live[i]!;
            phone[i]!.push(`media refused: phone got ${(await ask("upload")).conversation}`);
            const blob = await servers[i]!.publishMediaBlob({ mediaType: "document", plaintext: new Uint8Array(4096 + i) });
            phone[i]!.push(`media refused: phone got ${(await ask("download", () => peer.sendDocumentMessage({
              directPath: servers[i]!.mediaUrl(blob.path),
              mediaKey: blob.mediaKey,
              fileSha256: blob.fileSha256,
              fileEncSha256: blob.fileEncSha256,
              fileLength: blob.fileLength,
              mimetype: "application/pdf",
              fileName: "gift.pdf",
            }))).conversation}`);
          }
          dead = "all";
          for (const end of open) end.destroy();
          open.clear();
          await new Promise<void>((done) => setTimeout(done, 8000));
          dead = "none";
          for (let i = 0; i < sessions; i++) {
            const { peer, ask } = await session(i, 2);
            phone[i]!.push(`proxy back: phone got ${(await ask("ping")).conversation}`);
            phone[i]!.push(`proxy back: phone got ${(await ask("upload")).documentMessage.fileName}`);
            const blob = await servers[i]!.publishMediaBlob({ mediaType: "document", plaintext: new Uint8Array(8192 + i) });
            phone[i]!.push(`proxy back: phone got ${(await ask("download", () => peer.sendDocumentMessage({
              directPath: servers[i]!.mediaUrl(blob.path),
              mediaKey: blob.mediaKey,
              fileSha256: blob.fileSha256,
              fileEncSha256: blob.fileEncSha256,
              fileLength: blob.fileLength,
              mimetype: "application/pdf",
              fileName: "gift.pdf",
            }))).conversation}`);
            phone[i]!.push(`phone got ${(await ask("bye")).conversation}`);
          }
        } else {
          const login = async (i: number) => {
            const server = servers[i]!;
            const pipeline = await within(`login ${i}`, nthLogin(i, ++got[i]!));
            const peer = await server.createFakePeer({ jid: `${SELF + i}@s.whatsapp.net` }, pipeline);
            const ask = async (text: string, send: () => Promise<void> = () => peer.sendConversation(text)): Promise<any> => {
              const reply = peer.expectMessage({ timeoutMs: 80000 });
              await send();
              const received = await within(`reply ${i} to ${text}`, reply);
              asked++;
              return received.message.deviceSentMessage?.message ?? received.message;
            };
            return { peer, ask };
          };
          const live = await Promise.all(Array.from({ length: sessions }, (_, i) => login(i)));
          const each = (step: (i: number, ask: (typeof live)[number]["ask"]) => Promise<void>): Promise<unknown> =>
            Promise.all(live.map((session, i) => step(i, session.ask)));
          await each(async (i, ask) => void phone[i]!.push(`phone got ${(await ask("ping")).conversation}`));
          await phase("first");
          await each(async (i, ask) => void phone[i]!.push(`phone got ${(await ask("ping2")).conversation}`));
          await phase("text");
          if (process.env.ZAPO_NO_MEDIA !== "1") {
          await each(async (i, ask) => {
            const server = servers[i]!;
            const sent = (await ask("upload")).documentMessage;
            const stored = server.capturedMediaUploadSnapshot().map((u: any) => u).reverse();
            let bytes: Uint8Array | null = null;
            for (const u of stored) {
              try {
                bytes = (await WaMediaCrypto.decryptBytes("document", sent.mediaKey, u.encryptedBytes)).plaintext;
                break;
              } catch {
                // another session's upload
              }
            }
            phone[i]!.push(`phone got document ${sent.fileName} ${bytes?.length} ${bytes === null ? "?" : sha(bytes)}`);
          });
          await phase("upload");
          await each(async (i, ask) => {
            const server = servers[i]!;
            const peer = live[i]!.peer;
            const gift = new Uint8Array((mediaKb > 0 ? mediaKb * 1024 : 1024 * 1024) + 777 + i);
            for (let k = 0; k < gift.length; k++) gift[k] = (k * 13 + (k >>> 11) + 5 + i) & 0xff;
            const blob = await server.publishMediaBlob({ mediaType: "document", plaintext: gift });
            phone[i]!.push(`phone sends document ${gift.length} ${sha(gift)}`);
            phone[i]!.push(`phone got ${(await ask("download", () => peer.sendDocumentMessage({
              directPath: server.mediaUrl(blob.path),
              mediaKey: blob.mediaKey,
              fileSha256: blob.fileSha256,
              fileEncSha256: blob.fileEncSha256,
              fileLength: blob.fileLength,
              mimetype: "application/pdf",
              fileName: "gift.pdf",
            }))).conversation}`);
          });
          await phase("download");
          }
          if (CUT_EVERY > 0 && (round + 1) % CUT_EVERY === 0) {
            await new Promise<void>((done) => setTimeout(done, 1500));
            dead = "all";
            const victims = kind === "bare" ? [...incoming] : [...open];
            console.error(`CUT ${label} round=${round + 1} sockets=${victims.length}`);
            for (const end of victims) end.destroy();
            await new Promise<void>((done) => setTimeout(done, 3000));
            dead = "none";
            await Promise.all(live.map(async (session, i) => {
              const next = await login(i);
              live[i] = next;
              phone[i]!.push(`after the cut: phone got ${(await next.ask("ping")).conversation}`);
            }));
          }
          await Promise.all(live.map(async ({ ask }, i) => {
            phone[i]!.push(`phone got ${(await ask("bye")).conversation}`);
          }));
        }
        await within(`round ${round} idle`, appLine(`round ${round} idle`));
        await phase("bye");
        const long = process.env.ZAPO_LONG === "1";
        const sampled = !long || (round + 1) % 10 === 0;
        if (sampled) {
        await new Promise<void>((done) => setTimeout(done, 6000));
        if (long) await classes(`r=${round + 1} quiet=6`);
        if (long && (round + 1) % 50 === 0) {
          await new Promise<void>((done) => setTimeout(done, 5000));
          await classes(`r=${round + 1} quiet=11`);
          maps(round + 1);
        }
        let sockets = -1;
        let fds = -1;
        let rss = -1;
        let anon = -1;
        let peak = -1;
        let ticks = -1;
        try {
          const list = readdirSync(`/proc/${client.pid}/fd`);
          fds = list.length;
          sockets = list.filter((fd) => {
            try {
              return readlinkSync(`/proc/${client.pid}/fd/${fd}`).startsWith("socket:");
            } catch {
              return false;
            }
          }).length;
          const status = readFileSync(`/proc/${client.pid}/status`, "utf8");
          rss = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? -1);
          peak = Number(/VmHWM:\s+(\d+)/.exec(status)?.[1] ?? -1);
          anon = Number(/Anonymous:\s+(\d+)/.exec(readFileSync(`/proc/${client.pid}/smaps_rollup`, "utf8"))?.[1] ?? -1);
          const stat = readFileSync(`/proc/${client.pid}/stat`, "utf8");
          const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
          ticks = Number(fields[11]) + Number(fields[12]);
        } catch {
          // not Linux
        }
        await phase("idle");
        console.error(`ROW ${label} round=${round + 1} anonKB=${anon} rssKB=${rss} peakKB=${peak} fds=${fds} sockets=${sockets} tunnels=${open.size} cpuMs=${ticks * 10} exchanges=${asked}`);
        samples.push({ sockets, rss, tunnels: open.size, halfClosed: [...open].filter((s) => finned.has(s)).length, connects: tunnels.socket + tunnels.media });
        }
        if (census !== undefined || nodeProbe) {
          client.kill("SIGUSR2"); // the client idles for two seconds after saying so
          await new Promise<void>((done) => setTimeout(done, 1500));
        }
      }
      if (perf !== null) {
        const ended = new Promise((done) => perf!.on("exit", done));
        perf.kill("SIGINT");
        await ended;
      }
      code = await within("exit", exited);
    } catch (error) {
      failed = String(error);
    }
    client.kill();
    const direct = accepted.filter((p) => !dialed.has(p)).length;
    console.error(`ENDS ${label} fin=${ends.fin} errors=${JSON.stringify(ends.errors)} open=${samples.map((s) => s.tunnels).join(",")} of which finned=${samples.map((s) => s.halfClosed).join(",")} connects per round=${samples.map((s, i) => s.connects - (samples[i - 1]?.connects ?? 0)).join(",")}`);
    console.error(`MEM ${label} accepted=${accepted.length} direct=${direct} refused=${refused.socket}/${refused.media} sockets=${samples.map((s) => s.sockets).join(",")} rssKB=${samples.map((s) => s.rss).join(",")} tunnels=${samples.map((s) => s.tunnels).join(",")} opened socket=${tunnels.socket} media=${tunnels.media}`);
    const _flat = samples.length === rounds && samples.every((s) => s.tunnels === 0 && s.sockets === samples[0]!.sockets);
    // bare is the positive control of the direct counter: nothing tunnels, and it must see the connections
    const used = kind === "bare" ? tunnels.socket + tunnels.media === 0 && direct > 0
      : kind === "socksws" ? tunnels.socket > 0 && tunnels.media === 0 && direct > 0
      : tunnels.socket > 0 && tunnels.media > 0 && direct === 0 && (!dies || (refused.media > 0 && refused.socket > 0));
    const connected = accepted.length + tunnels.socket + tunnels.media + refused.socket + refused.media > 0;
    console.error(`ERRORS ${label} clientStderrLines=${noise} failedLines=${said.flat().filter((l) => l.includes("failed")).length}`);
    out.push(`== ${label}`, ...said.flatMap((lines, i) => lines.map((l) => `${i} ${l}`)), ...rest, ...phone.flatMap((lines, i) => lines.map((l) => `${i} ${l}`)));
    out.push(`proxy ${!connected ? "no connection" : used ? "as expected" : `NOT AS EXPECTED (socket tunnels ${tunnels.socket}, media tunnels ${tunnels.media}, direct ${direct}, refused ${refused.socket}/${refused.media})`}; direct ${kind === "bare" ? (direct > 0 ? "seen" : "none") : String(direct)}; client exit ${code}`);
    if (failed !== "") out.push(failed);
    if (failed !== "" || code !== 0 || !used) failures++;
    for (const end of open) end.destroy();
    open.clear();
    for (const s of servers) await s.stop();
  }
}
console.log(out.join("\n"));
proxy.close();
socks.close();
process.exit(failures === 0 ? 0 : 1);
