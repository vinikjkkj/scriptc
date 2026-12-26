// The measured twin of zapo-userform.ts: the same complete client behind the same authenticating proxy, asked to upload
// and download several times and to live through many cuts. It hashes nothing (the proof driver does that), so the media
// steps cost what the library costs. peer-userperf.mts samples this process from outside.
import { HttpsProxyAgent } from "https-proxy-agent";
import { createStore, WaClient } from "zapo-js";

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
};

const say = (line: string): void => console.log(`app ${line}`);

const UPLOAD_BYTES = 5 * 1024 * 1024 + 12345;
let prepared = new Uint8Array(0);

async function main(): Promise<void> {
  const agent = new HttpsProxyAgent(env("ZAPO_PROXY"));
  const client = new WaClient({
    store: createStore(),
    sessionId: "userperf",
    connectTimeoutMs: 30000,
    chatSocketUrls: [env("ZAPO_WS_URL")],
    testHooks: {
      noiseRootCa: { publicKey: Buffer.from(env("ZAPO_WS_CA_PUB"), "hex"), serial: Number(env("ZAPO_WS_CA_SERIAL")) },
    },
    proxy: { ws: agent, mediaUpload: agent, mediaDownload: agent, linkPreview: agent },
    linkPreview: { enabled: true, allowPrivateHosts: true, fetchTimeoutMs: 20000 },
  });
  client.on("auth_qr", ({ qr }) => say(`[qr] ${qr}`));
  client.on("message", (event) => {
    const chat = event.key.remoteJid;
    if (chat === null || chat === undefined) return;
    const run = async (): Promise<void> => {
      if (event.message?.documentMessage) {
        const bytes = await client.message.downloadBytes(event);
        await client.message.send(chat, { conversation: `downloaded ${String(bytes.length)}` });
        return;
      }
      const text = event.message?.conversation;
      if (typeof text !== "string" || text === "") return;
      if (text === "prepare") {
        prepared = new Uint8Array(UPLOAD_BYTES);
        for (let i = 0; i < prepared.length; i++) prepared[i] = (i * 31 + (i >>> 8) * 7 + 3) & 0xff;
        await client.message.send(chat, { conversation: "prepared" });
      } else if (text === "upload") {
        await client.message.send(chat, { type: "document", media: prepared, mimetype: "application/pdf", fileName: "big.pdf" });
      } else if (text === "link") {
        await client.message.send(chat, { type: "text", text: `see ${env("ZAPO_LINK_URL")}`, linkPreview: true });
      } else if (text === "resources") {
        const active = process.getActiveResourcesInfo();
        let timers = 0;
        for (const kind of active) if (kind === "Timeout") timers++;
        let listeners = 0;
        for (const name of ["message", "auth_qr", "connection", "message_protocol"] as const) listeners += client.listenerCount(name);
        await client.message.send(chat, { conversation: `timers ${String(timers)} listeners ${String(listeners)}` });
      } else {
        await client.message.send(chat, { conversation: `re: ${text}` });
      }
      if (text !== "bye") return;
      await client.disconnect();
      process.exit(0);
    };
    run().catch((error: unknown) => {
      say(`send failed ${String(error)}`);
      process.exit(1);
    });
  });
  await client.connect();
}

main().catch((error: unknown) => {
  say(`failed ${String(error)}`);
  process.exit(1);
});
