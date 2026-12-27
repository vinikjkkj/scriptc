// The client under test: every kind of message a user sends, then what arrives, printed as the events and the history
// sink hand it over. Every "app " line is compared with the same program run by Node (wirediff.py).
import { createPostgresStore } from "@zapo-js/store-postgres";
import { createStore, WaClient } from "zapo-js";
import type { WaHistorySyncItem, WaIncomingMessageEvent } from "zapo-js";

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
};

/** Plain data of anything, keys in the object's own order; a key that is there with no value is kept. */
function canon(value: unknown, depth: number): unknown {
  if (value === undefined) return "<undefined>";
  if (value === null) return null;
  if (typeof value === "bigint") return `<bigint ${value.toString()}>`;
  if (typeof value === "function") return "<function>";
  if (typeof value !== "object") return value;
  if (value instanceof Uint8Array) return `<bytes ${Buffer.from(value).toString("hex")}>`;
  if (value instanceof Error) return `<error ${value.message}>`;
  if (depth > 14) return "<deep>";
  if (Array.isArray(value)) return value.map((item: unknown) => canon(item, depth + 1));
  const out: Record<string, unknown> = {};
  const source = value as Record<string, unknown>;
  for (const key of Object.keys(source)) out[key] = canon(source[key], depth + 1);
  return out;
}

const say = (label: string, value: unknown): void =>
  console.log(`app ${label} ${JSON.stringify(canon(value, 0))}`);

const bytes = (length: number, seed: number): Uint8Array => {
  const out = new Uint8Array(length);
  for (let i = 0; i < out.length; i++) out[i] = (i * seed + (i >>> 7) + 11) & 0xff;
  return out;
};

const CONTACT = "5511999990000@s.whatsapp.net";
const NEWSLETTER = "120363000000000001@newsletter";
const GROUP = "120363000000000777@g.us";

async function main(): Promise<void> {
  const postgres = createPostgresStore({ pool: { connectionString: env("ZW_PG") === "memory" ? "postgres://x" : env("ZW_PG") } });
  // ZW_PG=memory is the local smoke run of the scenario; CI always runs on Postgres.
  const store = env("ZW_PG") === "memory" ? createStore() : createStore({
    backends: { postgres },
    providers: {
      auth: "postgres",
      signal: "postgres",
      preKey: "postgres",
      session: "postgres",
      identity: "postgres",
      senderKey: "postgres",
      appState: "postgres",
      privacyToken: "postgres",
      messages: "postgres",
      threads: "postgres",
      contacts: "postgres",
    },
  });
  const customSink = process.env["ZW_SINK"] === "1";
  const client = new WaClient({
    store,
    sessionId: "wire",
    connectTimeoutMs: 30000,
    chatSocketUrls: [env("ZAPO_WS_URL")],
    testHooks: {
      noiseRootCa: { publicKey: Buffer.from(env("ZAPO_WS_CA_PUB"), "hex"), serial: Number(env("ZAPO_WS_CA_SERIAL")) },
    },
    linkPreview: { enabled: true, allowPrivateHosts: true, fetchTimeoutMs: 20000 },
    history: customSink
      ? {
          sink: {
            item: (item: WaHistorySyncItem): void => {
              say(`sink ${item.kind}`, item);
              if (item.kind === "conversations") say("sink-has-messages", "messages" in item.value);
            },
            commit: (chunk): void => say("sink commit", chunk),
          },
        }
      : {},
  });

  let go: (event: WaIncomingMessageEvent) => void = () => {};
  const started = new Promise<WaIncomingMessageEvent>((done) => (go = done));
  const waiting = new Map<string, () => void>();
  const early = new Set<string>();
  /** Resolves when the contact has sent this command. */
  const command = (name: string): Promise<void> =>
    new Promise((done) => {
      if (early.delete(name)) done();
      else waiting.set(name, done);
    });

  client.on("auth_qr", ({ qr }) => console.log(`app [qr] ${qr}`));
  client.on("auth_paired", ({ credentials }) => say("ev auth_paired", credentials.meJid));
  client.on("connection", (event) => say("ev connection", event.status));
  client.on("message", (event) => {
    say("ev message", event);
    const text = event.message?.conversation;
    if (typeof text !== "string" || !text.startsWith("cmd ")) return;
    const name = text.slice(4);
    if (name === "go") return go(event);
    const done = waiting.get(name);
    if (done) {
      waiting.delete(name);
      done();
    } else early.add(name);
  });
  client.on("message_send", (event) => say("ev message_send", event));
  client.on("message_addon", (event) => say("ev message_addon", event));
  client.on("message_protocol", (event) => say("ev message_protocol", event));
  client.on("message_unavailable", (event) => say("ev message_unavailable", event));
  client.on("receipt", (event) => say("ev receipt", event));
  client.on("newsletter", (event) => say("ev newsletter", event));
  client.on("history_sync_chunk", (event) => say("ev history_sync_chunk", event));
  client.on("stanza_error", (event) => say("ev stanza_error", event));
  client.on("debug_client_error", (event) => say("ev debug_client_error", event));
  client.on("debug_unhandled_stanza", (event) => say("ev debug_unhandled_stanza", event));
  await client.connect();

  const first = await started;
  const me = "5511920387975@s.whatsapp.net";
  const attempt = async (label: string, send: () => Promise<unknown>): Promise<void> => {
    try {
      say(`result ${label}`, await send());
    } catch (error) {
      say(`result ${label}`, `threw ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const thumb = bytes(300, 7);

  await attempt("W01", () => client.message.send(CONTACT, { type: "text", text: "plain @5511920387975 \u{1F389}" }, { id: "W01", mentions: [me], quote: first }));
  await attempt("W02", () => client.message.send(CONTACT, { type: "image", media: bytes(20011, 3), mimetype: "image/jpeg", caption: "img @5511920387975 \u{1F600}", width: 640, height: 480, jpegThumbnail: thumb }, { id: "W02", mentions: [me], quote: first }));
  await attempt("W03", () => client.message.send(CONTACT, { type: "video", media: bytes(70001, 5), mimetype: "video/mp4", caption: "vid @5511920387975", width: 1280, height: 720, seconds: 12, gifPlayback: false, jpegThumbnail: thumb }, { id: "W03", mentions: [me], quote: first }));
  await attempt("W04", () => client.message.send(CONTACT, { type: "audio", media: bytes(30007, 9), mimetype: "audio/mpeg", seconds: 7 }, { id: "W04", quote: first }));
  await attempt("W05", () => client.message.send(CONTACT, { type: "audio", media: bytes(9001, 11), mimetype: "audio/ogg; codecs=opus", ptt: true, seconds: 3, waveform: bytes(64, 13) }, { id: "W05", quote: first }));
  await attempt("W06", () => client.message.send(CONTACT, { type: "document", media: bytes(5 * 1024 * 1024 + 17, 15), mimetype: "application/pdf", fileName: "a.pdf", title: "doc title", caption: "doc @5511920387975", pageCount: 3 }, { id: "W06", mentions: [me], quote: first }));
  await attempt("W07", () => client.message.send(CONTACT, { type: "sticker", media: bytes(4003, 17), mimetype: "image/webp", width: 512, height: 512, isAnimated: false }, { id: "W07", quote: first }));
  await attempt("W08", () => client.message.send(CONTACT, { type: "ptv", media: bytes(50021, 19), mimetype: "video/mp4", width: 640, height: 640, seconds: 5 }, { id: "W08", quote: first }));
  await attempt("W09", () => client.message.send(CONTACT, { type: "image", media: bytes(1009, 21), mimetype: "image/png", caption: "once", width: 10, height: 20, viewOnce: true }, { id: "W09" }));
  await attempt("W10", () => client.message.send(CONTACT, { type: "video", media: bytes(2003, 23), mimetype: "video/mp4", seconds: 2, viewOnce: true }, { id: "W10" }));
  await attempt("W11", () => client.message.send(CONTACT, { type: "audio", media: bytes(3001, 25), mimetype: "audio/ogg; codecs=opus", ptt: true, seconds: 1, viewOnce: true }, { id: "W11" }));
  // View-once asked for by the send OPTIONS: the client re-wraps the built message with a spread over the media member.
  await attempt("V01", () => client.message.send(CONTACT, { type: "image", media: bytes(1201, 33), mimetype: "image/jpeg", caption: "once img @5511920387975", width: 31, height: 41, jpegThumbnail: thumb }, { id: "V01", viewOnce: true, mentions: [me], quote: first, expirationSeconds: 86400 }));
  await attempt("V02", () => client.message.send(CONTACT, { type: "video", media: bytes(2201, 35), mimetype: "video/mp4", caption: "once vid @5511920387975", width: 51, height: 61, seconds: 9, gifPlayback: false }, { id: "V02", viewOnce: true, mentions: [me], quote: first, forward: true }));
  await attempt("V03", () => client.message.send(CONTACT, { type: "audio", media: bytes(3201, 37), mimetype: "audio/ogg; codecs=opus", ptt: true, seconds: 4, waveform: bytes(64, 39) }, { id: "V03", viewOnce: true, quote: first }));
  await attempt("W12", () => client.message.send(CONTACT, { type: "text", text: `see ${env("ZAPO_LINK_URL")}`, linkPreview: true }, { id: "W12", expirationSeconds: 86400 }));
  await attempt("W13", () => client.message.send(CONTACT, { type: "text", text: "given https://example.invalid/x", linkPreview: { matchedText: "https://example.invalid/x", title: "Given", description: "by the caller" } }, { id: "W13", forward: true }));
  await attempt("W14", () => client.message.send(CONTACT, { type: "reaction", emoji: "👍", target: first }, { id: "W14" }));
  await attempt("W15", () => client.message.send(CONTACT, { conversation: "edited text" }, { id: "W15", editKey: { id: "W01" } }));
  await attempt("W16", () => client.message.send(CONTACT, { type: "revoke", target: { remoteJid: CONTACT, id: "W02", fromMe: true } }, { id: "W16" }));
  await attempt("W17", () => client.status.send({ content: { type: "image", media: bytes(5003, 27), mimetype: "image/jpeg", caption: "status", width: 90, height: 60 }, recipients: [CONTACT], options: { id: "W17" } }));
  await attempt("W18", () => client.status.send({ content: "status text", recipients: [CONTACT], options: { id: "W18" } }));
  await attempt("W19", () => client.newsletter.send(NEWSLETTER, "newsletter text", { stanzaId: "W19" }));
  await attempt("W20", () => client.newsletter.send(NEWSLETTER, { type: "image", media: bytes(2503, 29), mimetype: "image/jpeg", caption: "nl image", width: 33, height: 44 }, { stanzaId: "W20" }));
  await attempt("W21", () => client.message.send(CONTACT, { type: "image", media: bytes(777, 31), mimetype: "image/jpeg", caption: "asked again", width: 8, height: 9 }, { id: "W21", quote: first }));
  await command("retried");
  // The record flows the width-copy census left visible: a group-history share (the direct group path) and the memory stores' own records with their expiry.
  await attempt("W22", async () => (await client.message.shareGroupHistory(GROUP, { toJids: [CONTACT], messages: [{ key: { id: "HIST-1", remoteJid: GROUP, fromMe: false, participant: CONTACT }, message: { conversation: "old message" }, messageTimestamp: 1700000000 }] })).historyReceivers);
  const rows = store.session("wire");
  await rows.deviceList.upsertUserDevicesBatch([{ userJid: CONTACT, deviceJids: [CONTACT], updatedAtMs: Date.now() }]);
  await rows.chatMetadata.upsertChatMetadata({ chatJid: CONTACT, ephemeralExpiration: 60, updatedAtMs: Date.now() });
  await rows.groupMetadata.upsertGroupMetadata({ groupJid: GROUP, participants: [CONTACT], updatedAtMs: Date.now() });
  say("row deviceList", await rows.deviceList.getUserDevicesBatch([CONTACT]));
  say("row chatMetadata", await rows.chatMetadata.getChatMetadata(CONTACT));
  say("row groupMetadata", await rows.groupMetadata.getGroupMetadata(GROUP));
  await attempt("done", () => client.message.send(CONTACT, { conversation: "done" }, { id: "Wdone" }));
  await command("bye");
  await new Promise<void>((done) => setTimeout(done, 3000));
  await client.disconnect();
  await store.destroy();
  say("end", "disconnected");
  process.exit(0);
}

main().catch((error: unknown) => {
  say("failed", String(error));
  process.exit(1);
});
