// zapo-shared.ts on the MySQL store: one pool, one root store and a cleanup poller per session, the shape of the REST app.
// Several complete zapo clients sharing ONE proxy agent, the way a program that runs many sessions behind a proxy does:
// the same object is the socket's, the media upload's and the media download's. ZAPO_KIND picks it: https
// (https-proxy-agent), socks (socks-proxy-agent) or bare (a `new https.Agent()` for the media only, no proxy). The clients
// connect one after another, stay connected together, send and receive, leave, and come back ZAPO_ROUNDS times.
// Every "app " line is compared with the same program run by Node.
import { createHash } from "node:crypto";
import https from "node:https";
import { HttpsProxyAgent } from "https-proxy-agent";
import { SocksProxyAgent } from "socks-proxy-agent";
import { createStore, WaClient } from "zapo-js";
import { createMysqlPool, createMysqlStore } from "@zapo-js/store-mysql";

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
};

const say = (line: string): void => console.log(`app ${line}`);
const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const delay = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const SESSIONS = Number(env("ZAPO_SESSIONS"));
const ROUNDS = Number(env("ZAPO_ROUNDS"));
const KIND = env("ZAPO_KIND");

const sharedAgent = (): https.Agent => {
  if (KIND === "https") return new HttpsProxyAgent(env("ZAPO_PROXY"));
  if (KIND === "socks" || KIND === "socksws") return new SocksProxyAgent(env("ZAPO_SOCKS"));
  return new https.Agent();
};

const payload = (index: number): Uint8Array => {
  const bytes = new Uint8Array((Number(process.env["ZAPO_MEDIA_KB"] ?? "0") || 1024) * 1024 + 4321);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + (i >>> 8) * 7 + index) & 0xff;
  return bytes;
};

async function main(): Promise<void> {
  const agent = sharedAgent();
  // socksws: one tunnel per session (the socket's), the media of the same traffic dialled directly
  const media = KIND === "socksws" ? new https.Agent() : agent;
  const transports = { ws: KIND === "bare" ? undefined : agent, mediaUpload: media, mediaDownload: media, linkPreview: media };
  const pool = createMysqlPool({
    host: "127.0.0.1",
    port: 3306,
    user: "root",
    password: "p",
    database: env("ZAPO_DB"),
    connectionLimit: 10,
    waitForConnections: true,
    disableEval: true,
  });
  const backend = createMysqlStore({ pool });
  const store = createStore({
    backends: { mysql: backend },
    providers: {
      auth: "mysql",
      signal: "mysql",
      preKey: "mysql",
      session: "mysql",
      identity: "mysql",
      senderKey: "mysql",
      appState: "mysql",
      privacyToken: "mysql",
      messages: "mysql",
      threads: "mysql",
      contacts: "mysql",
    },
  });
  const memory = process.env["ZAPO_STORE"] === "memory";
  const chosen = memory ? createStore() : store;
  if (!memory) for (let index = 0; index < SESSIONS; index++) backend.startCleanup(`s${index}`);
  for (let round = 0; round < ROUNDS; round++) {
    const clients: WaClient[] = [];
    const left: Promise<void>[] = [];
    for (let index = 0; index < SESSIONS; index++) {
      const client = new WaClient({
        store: chosen,
        sessionId: `s${index}`,
        connectTimeoutMs: 30000,
        chatSocketUrls: [env(`ZAPO_WS_URL_${index}`)],
        testHooks: {
          noiseRootCa: {
            publicKey: Buffer.from(env(`ZAPO_WS_CA_PUB_${index}`), "hex"),
            serial: Number(env(`ZAPO_WS_CA_SERIAL_${index}`)),
          },
        },
        proxy: transports,
      });
      clients.push(client);
      let opened!: () => void;
      const open = new Promise<void>((done) => (opened = done));
      let gone!: () => void;
      left.push(new Promise<void>((done) => (gone = done)));
      client.on("auth_qr", ({ qr }) => say(`${index} [qr] ${qr}`));
      client.on("auth_paired", ({ credentials }) => say(`${index} paired ${credentials.meJid ?? "?"}`));
      client.on("connection", (event) => {
        if (event.status === "open") opened();
      });
      client.on("message", (event) => {
        const chat = event.key.remoteJid;
        if (chat === null || chat === undefined) return;
        const run = async (): Promise<void> => {
          if (event.message?.documentMessage) {
            let reply = "downloaded";
            try {
              const bytes = await client.message.downloadBytes(event);
              say(`${index} downloaded ${String(bytes.length)} ${sha(bytes)}`);
            } catch {
              reply = "download failed";
              say(`${index} ${reply}`);
            }
            await client.message.send(chat, { conversation: reply });
            return;
          }
          const text = event.message?.conversation;
          if (typeof text !== "string" || text === "") return;
          say(`${index} message ${text}`);
          if (text === "upload") {
            const bytes = payload(index);
            say(`${index} uploading ${String(bytes.length)} ${sha(bytes)}`);
            try {
              await client.message.send(chat, { type: "document", media: bytes, mimetype: "application/pdf", fileName: `up${index}.pdf` });
            } catch {
              say(`${index} upload failed`);
              await client.message.send(chat, { conversation: "upload failed" });
            }
          } else {
            await client.message.send(chat, { conversation: `re: ${text}` });
          }
          if (text !== "bye") return;
          await client.disconnect();
          gone();
        };
        run().catch((error: unknown) => {
          say(`${index} send failed ${String(error)}`);
          process.exit(1);
        });
      });
      await client.connect();
      await open;
      say(`${index} open`);
    }
    say(`round ${round} connected ${clients.length}`);
    await Promise.all(left);
    await delay(1000);
    say(`round ${round} idle`);
    // the long run: short silences, a longer one before each sample (every 10th round) and 13 s every 50th
    const long = process.env["ZAPO_LONG"] === "1";
    await delay(!long ? 8000 : round % 50 === 49 ? 16000 : round % 10 === 9 ? 8000 : 3500);
  }
  say("done");
  process.exit(0);
}

main().catch((error: unknown) => {
  say(`failed ${String(error)}`);
  process.exit(1);
});
