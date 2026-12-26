/* eslint-disable @typescript-eslint/no-explicit-any -- the fake server is loaded by path, untyped */
// The other end of zapo-wire.ts, always on Node: the zapo fake server, a contact and the account's own phone. Writes one
// JSON line per thing seen to $ZW_OUT: what the server decoded from the client, the client's own lines and, after the
// client has exited, the rows it left in Postgres. usage: peer-wire.mts <client-command> [args...]
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";

const [exe, ...exeArgs] = process.argv.slice(2);
const OUT = process.env.ZW_OUT!;
const fake = resolve(process.env.ZAPO_FAKE_SERVER!);
const certs = mkdtempSync(join(tmpdir(), "zapo-wire-"));
const caFile = join(certs, "media.pem");
const keyFile = join(certs, "media-key.pem");
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-keyout", keyFile, "-out", caFile,
  "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"], { stdio: "pipe" });
const listener = join(fake, "src/infra/WaFakeMediaHttpsServer.ts");
let source = readFileSync(listener, "utf8");
for (const [name, file] of [["FAKE_MEDIA_TLS_CERT_PEM", caFile], ["FAKE_MEDIA_TLS_KEY_PEM", keyFile]] as const) {
  const from = new RegExp(`const ${name} = \`[^\`]+\``);
  if (!from.test(source)) throw new Error(`the fake server's media certificate moved: ${name}`);
  source = source.replace(from, `const ${name} = \`${readFileSync(file, "utf8").trim()}\``);
}
writeFileSync(listener, source);
const load = (rel: string) => import(pathToFileURL(join(fake, "src", rel)).href);
const { FakeWaServer } = await load("api/FakeWaServer");
const { parsePairingQrString } = await load("protocol/auth/pair-device");
const { bytesToHex } = await load("transport/util");
const { proto } = await load("transport/protos");

const SELF = "5511920387975";
const CONTACT = "5511999990000@s.whatsapp.net";

function canon(value: unknown, depth = 0): unknown {
  if (value === undefined) return "<undefined>";
  if (value === null) return null;
  if (typeof value === "bigint") return `<bigint ${value}>`;
  if (typeof value === "function") return "<function>";
  if (typeof value !== "object") return value;
  if (value instanceof Uint8Array) return `<bytes ${Buffer.from(value).toString("hex")}>`;
  if (value instanceof Date) return "<date>";
  if (depth > 14) return "<deep>";
  if (Array.isArray(value)) return value.map((item) => canon(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) out[key] = canon((value as Record<string, unknown>)[key], depth + 1);
  return out;
}
const record = (label: string, value: unknown): void => appendFileSync(OUT, `${JSON.stringify([label, canon(value)])}\n`);

const page = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end('<html><head><title>Wire page</title><meta property="og:title" content="Wire page">' +
    '<meta property="og:description" content="local"></head><body>hello</body></html>');
});
await new Promise<void>((done) => page.listen(0, "127.0.0.1", done));
const server = await FakeWaServer.start({ host: "127.0.0.1", port: 0, path: "/ws/chat" });
// `group_history_send`: WhatsApp gates the sender side of a history share per account
server.setAbProps({ props: [{ configCode: 15313, configValue: "true" }] });

let qrSeen!: (qr: string) => void;
const qr = new Promise<string>((done) => (qrSeen = done));
let loggedIn!: (pipeline: any) => void;
const login = new Promise<any>((done) => (loggedIn = done));
let paired = false;
server.onAuthenticatedPipeline(async (pipeline: any) => {
  if (pipeline.clientPayload?.kind === "registration" && !paired) {
    paired = true;
    await server.runPairing(pipeline, { deviceJid: `${SELF}:63@s.whatsapp.net`, deviceLid: "100000000000001:63@lid" }, async () => {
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
    ZAPO_LINK_URL: `http://127.0.0.1:${(page.address() as AddressInfo).port}/article`,
    NODE_EXTRA_CA_CERTS: caFile,
  },
});
let pending = "";
client.stdout.setEncoding("utf8");
client.stdout.on("data", (chunk: string) => {
  pending += chunk;
  for (let at = pending.indexOf("\n"); at >= 0; at = pending.indexOf("\n")) {
    const line = pending.slice(0, at);
    pending = pending.slice(at + 1);
    if (!line.startsWith("app ")) continue;
    if (line.startsWith("app [qr] ")) {
      qrSeen(line.slice(9));
      continue;
    }
    const rest = line.slice(4);
    const json = rest.search(/ ["{[0-9tfn]/);
    appendFileSync(OUT, `${JSON.stringify([`app ${rest.slice(0, json)}`, JSON.parse(rest.slice(json + 1))])}\n`);
  }
});
client.stderr.pipe(process.stderr);
const exited = new Promise<number | string>((done) => client.on("exit", (code, signal) => done(code ?? String(signal))));
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

let failed = "";
try {
  const pipeline = await Promise.race([login, sleep(90000).then(() => Promise.reject(new Error("no login")))]);
  const phone = await server.createFakePeer({ jid: `${SELF}@s.whatsapp.net` }, pipeline);
  const contact = await server.createFakePeer({ jid: CONTACT }, pipeline);

  // every message stanza the client sends, decoded in the order it arrived
  const seen = new Map<string, number>();
  let chain: Promise<void> = Promise.resolve();
  server.onCapturedStanza((node: any) => {
    if (node.tag !== "message") return;
    chain = chain.then(async () => {
      const id: string = node.attrs.id;
      const n = (seen.get(id) ?? 0) + 1;
      const label = `wire ${id}#${n}`;
      try {
        const children: any[] = Array.isArray(node.content) ? node.content : [];
        record(`${label} stanza`, { attrs: node.attrs, children: children.map((c) => ({ tag: c.tag, attrs: c.attrs })) });
        const plain = children.find((c) => c.tag === "plaintext");
        if (plain) record(`${label} contact`, proto.Message.decode(plain.content));
        else if (node.attrs.to === "status@broadcast") {
          // the peers' own group listeners take these
        } else {
          for (const [who, peer] of [["contact", contact], ["phone", phone]] as const) {
            const got = await peer.decryptStanza(node);
            if (got) record(`${label} ${who}`, got.message);
          }
        }
      } catch (error) {
        record(`${label} undecodable`, String(error));
      }
      seen.set(id, n);
    });
  });
  const arrived = async (id: string, times = 1, ms = 60000): Promise<boolean> => {
    const until = Date.now() + ms;
    while ((seen.get(id) ?? 0) < times) {
      if (Date.now() > until || client.exitCode !== null) return false;
      await sleep(50);
    }
    return true;
  };
  // one listener at a time: a listener takes the next status it sees
  const status = (n: number): Promise<void> =>
    contact.expectGroupMessage("status@broadcast", { timeoutMs: 240000, senderJid: `${SELF}:63@s.whatsapp.net` }).then(
      (got: any) => {
        record(`wire status ${got.stanza.attrs.id}`, got.message);
        return n > 1 ? status(n - 1) : undefined;
      },
      (error: unknown) => record("wire status undecodable", String(error)),
    );
  const statuses = status(2);
  server.createFakeGroup({ groupJid: "120363000000000777@g.us", subject: "wire", participants: [contact], creator: SELF });

  await contact.sendConversation("cmd go", { id: "P00" });
  if (!(await arrived("W21", 1, 240000))) record("peer missing", "W21");
  // the contact could not read the last one: it asks again, and the client replays it
  await contact.sendRetryReceipt("W21");
  if (!(await arrived("W21", 2))) record("peer missing", "the retry of W21");
  await Promise.race([statuses, sleep(10000)]);
  await contact.sendConversation("cmd retried", { id: "P01" });
  if (!(await arrived("Wdone"))) record("peer missing", "Wdone");

  const blob = await server.publishMediaBlob({ mediaType: "image", plaintext: new Uint8Array(1234).fill(7) });
  await contact.sendMessage({ imageMessage: {
    directPath: server.mediaUrl(blob.path), mediaKey: blob.mediaKey, fileSha256: blob.fileSha256,
    fileEncSha256: blob.fileEncSha256, fileLength: blob.fileLength, mimetype: "image/jpeg", caption: "in @5511920387975",
    width: 11, height: 12, contextInfo: { mentionedJid: [`${SELF}@s.whatsapp.net`], stanzaId: "W01", participant: `${SELF}@s.whatsapp.net`, quotedMessage: { conversation: "plain \u{1F389} \u{1F468}\u200D\u{1F469}" } },
  } }, { id: "P02" });
  await contact.sendMessage({ extendedTextMessage: { text: "see https://example.invalid/y \u{1F389}", matchedText: "https://example.invalid/y", title: "In \u{1F389}", description: "preview \u{1F600}" } }, { id: "P03" });
  await contact.sendReaction({ targetMessageId: "W01", emoji: "🎉" }, { id: "P04" });
  await contact.sendMessageEdit({ targetMessageId: "P03", newText: "edited by the contact \u{1F389}" }, { id: "P05" });
  await contact.sendMessageRevoke({ targetMessageId: "P02" }, { id: "P06" });
  await contact.sendMessage({ viewOnceMessage: { message: { imageMessage: { mimetype: "image/jpeg", viewOnce: true, width: 1, height: 2 } } } }, { id: "P07" });
  // a phone that has not talked to this client yet starts its own session: the one above only ever received
  const primary = await server.createFakePeer({ jid: `${SELF}@s.whatsapp.net` }, pipeline);
  await primary.sendHistorySync({
    syncType: 0,
    conversations: [
      { id: CONTACT, name: "Contact \u{1F389}", unreadCount: 2, archived: false, pinned: 1, messages: [
        { id: "H1", timestamp: 1700000000, message: { conversation: "old text" } },
        { id: "H2", timestamp: 1700000001, fromMe: true, message: { imageMessage: { mimetype: "image/jpeg", caption: "old image \u{1F389}", width: 3, height: 4 } } },
        { id: "H3", timestamp: 1700000002 },
      ] },
      { id: "5511888880000@s.whatsapp.net", name: "Empty" },
    ],
    pushnames: [{ id: CONTACT, pushname: "Con \u{1F389} Tact" }],
  }, { id: "P08" });
  await sleep(5000);
  await contact.sendConversation("text \u{1F389}\u{1F600}x\u{1F680}", { id: "P10" });
  await contact.sendMessage({ pollCreationMessageV3: { name: "poll \u{1F389}", options: [{ optionName: "a \u{1F600}" }, { optionName: "\u{1F680}" }] } }, { id: "P11" });
  await contact.sendConversation("cmd bye", { id: "P09" });
  const code = await Promise.race([exited, sleep(60000).then(() => "did not exit")]);
  await chain;
  record("peer exit", code);
  if (code !== 0) failed = `client exit ${code}`;
} catch (error) {
  failed = String(error);
}
client.kill();

// the rows the client left
if (process.env.ZW_PG !== "memory") {
const db = new pg.Client({ connectionString: process.env.ZW_PG });
await db.connect();
const tables = await db.query("select tablename from pg_tables where schemaname = 'public' order by 1");
for (const { tablename } of tables.rows) {
  const rows = (await db.query(`select * from "${tablename}"`)).rows.map((row: Record<string, unknown>) => {
    const bytes = row["message_bytes"];
    if (bytes instanceof Uint8Array) row["message_bytes"] = proto.Message.decode(bytes);
    return canon(row);
  });
  // by the columns that are not random: the ids first, then the whole row
  const key = (row: any): string => `${row.message_id ?? row.thread_jid ?? row.jid ?? ""} ${JSON.stringify(row)}`;
  rows.sort((a, b) => (key(a) < key(b) ? -1 : 1));
  record(`db ${tablename} count`, rows.length);
  rows.forEach((row) => appendFileSync(OUT, `${JSON.stringify([`db ${tablename}`, row])}\n`));
}
await db.end();
}
if (failed !== "") console.log(failed);
page.close();
await server.stop();
process.exit(failed === "" ? 0 : 1);
