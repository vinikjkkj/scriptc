// The zapo client of a program that reaches WhatsApp through an http.Agent proxy: `proxy.ws` is an https-proxy-agent,
// which makes zapo take its transport from the `ws` package. It pairs, logs in, answers one message and leaves; every
// line it prints is compared with the same program run by Node.
import { HttpsProxyAgent } from "https-proxy-agent";
import { createStore, WaClient } from "zapo-js";

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
};

/** The lines the comparison reads: the library logs to the same stream. */
const say = (line: string): void => console.log(`app ${line}`);

async function main(): Promise<void> {
  const client = new WaClient({
    store: createStore(),
    sessionId: "proxy",
    connectTimeoutMs: 30000,
    chatSocketUrls: [env("ZAPO_WS_URL")],
    testHooks: {
      noiseRootCa: { publicKey: Buffer.from(env("ZAPO_WS_CA_PUB"), "hex"), serial: Number(env("ZAPO_WS_CA_SERIAL")) },
    },
    proxy: { ws: new HttpsProxyAgent(env("ZAPO_PROXY")) },
  });
  client.on("auth_qr", ({ qr }) => say(`[qr] ${qr}`));
  client.on("auth_paired", ({ credentials }) => say(`paired ${credentials.meJid ?? "?"}`));
  client.on("connection", (event) => say(`connection ${event.status}`));
  client.on("message", (event) => {
    const text = event.message?.conversation;
    if (typeof text !== "string" || text === "") return;
    say(`message ${text}`);
    const chat = event.key.remoteJid;
    if (chat === null || chat === undefined) return;
    client.message
      .send(chat, { conversation: `re: ${text}` })
      .then(async () => {
        say("replied");
        if (text !== "bye") return;
        await client.disconnect();
        say("disconnected");
        process.exit(0);
      })
      .catch((error: unknown) => {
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
