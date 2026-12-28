// The complete zapo client the way a program behind a proxy runs it: an https-proxy-agent for the socket, the media
// upload, the media download and the link preview. It meets a 407, pairs, answers, sends a 5 MiB document, downloads
// one, sends a link with its preview, loses the proxy mid-session, reconnects and leaves. Every "app " line is
// compared with the same program run by Node.
import { createHash } from "node:crypto";
import * as https from "node:https";
import { HttpsProxyAgent } from "https-proxy-agent";
import { createStore, WaClient } from "zapo-js";

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
};

/** The lines the comparison reads: the library logs to the same stream. */
const say = (line: string): void => console.log(`app ${line}`);

const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const UPLOAD_BYTES = 5 * 1024 * 1024 + 12345;

const document = (): Uint8Array => {
  const bytes = new Uint8Array(UPLOAD_BYTES);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + (i >>> 8) * 7 + 3) & 0xff;
  return bytes;
};

const options = (sessionId: string, agent: HttpsProxyAgent<string>) => ({
  store: createStore(),
  sessionId,
  connectTimeoutMs: 30000,
  chatSocketUrls: [env("ZAPO_WS_URL")],
  testHooks: {
    noiseRootCa: { publicKey: Buffer.from(env("ZAPO_WS_CA_PUB"), "hex"), serial: Number(env("ZAPO_WS_CA_SERIAL")) },
  },
  proxy: { ws: agent, mediaUpload: agent, mediaDownload: agent, linkPreview: agent },
  linkPreview: { enabled: true, allowPrivateHosts: true, fetchTimeoutMs: 20000 },
});

function rawGet(url: string, agent: HttpsProxyAgent<string>): Promise<void> {
  return new Promise<void>((done) => {
    const request = https.request(url, { agent }, (res) => {
      const hash = createHash("sha256");
      const blocks: string[] = [];
      let block = createHash("sha256");
      let inBlock = 0;
      let total = 0;
      let chunks = 0;
      const sizes: number[] = [];
      res.on("data", (chunk: Buffer) => {
        hash.update(chunk);
        total += chunk.length;
        chunks++;
        if (sizes.length < 12) sizes.push(chunk.length);
        let at = 0;
        while (at < chunk.length) {
          const take = Math.min(65536 - inBlock, chunk.length - at);
          block.update(chunk.subarray(at, at + take));
          at += take;
          inBlock += take;
          if (inBlock === 65536) {
            blocks.push(block.digest("hex").slice(0, 8));
            block = createHash("sha256");
            inBlock = 0;
          }
        }
      });
      res.on("end", () => {
        console.error(`diag raw status=${String(res.statusCode)} content-length=${String(res.headers["content-length"])} total=${String(total)} ` +
          `chunks=${String(chunks)} first=${sizes.join(",")} sha=${hash.digest("hex")}`);
        console.error(`diag raw blocks ${blocks.join(",")}`);
        done();
      });
    });
    request.on("error", (error) => {
      console.error(`diag raw error ${error.message}`);
      done();
    });
    request.end();
  });
}

async function refused(url: string): Promise<void> {
  const agent = new HttpsProxyAgent(url);
  agent.once("proxyConnect", (connect) => say(`proxy answered ${connect.statusCode} ${connect.statusText}`));
  const client = new WaClient({ ...options("refused", agent), connectTimeoutMs: 3000 });
  try {
    await client.connect();
    say("refused client connected");
  } catch (error) {
    say(`refused client failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  await client.disconnect();
  say("refused client gone");
}

async function main(): Promise<void> {
  await refused(env("ZAPO_PROXY_BAD"));
  await refused(env("ZAPO_PROXY_DEAD"));
  const agent = new HttpsProxyAgent(env("ZAPO_PROXY"));
  const client = new WaClient(options("userform", agent));
  client.on("auth_qr", ({ qr }) => say(`[qr] ${qr}`));
  client.on("auth_paired", ({ credentials }) => say(`paired ${credentials.meJid ?? "?"}`));
  client.on("connection", (event) => say(`connection ${event.status}`));
  client.on("message", (event) => {
    const chat = event.key.remoteJid;
    if (chat === null || chat === undefined) return;
    const run = async (): Promise<void> => {
      if (event.message?.documentMessage) {
        const url = event.message.documentMessage.directPath ?? "";
        let bytes: Uint8Array;
        try {
          bytes = await client.message.downloadBytes(event);
        } catch (error) {
          // DIAG (lab): the same object again, raw, through the same agent and with no abort signal
          await rawGet(url, agent);
          throw error;
        }
        say(`downloaded ${String(bytes.length)} ${sha(bytes)}`);
        await client.message.send(chat, { conversation: "downloaded" });
        return;
      }
      const text = event.message?.conversation;
      if (typeof text !== "string" || text === "") return;
      say(`message ${text}`);
      if (text === "upload") {
        const bytes = document();
        say(`uploading ${String(bytes.length)} ${sha(bytes)}`);
        await client.message.send(chat, { type: "document", media: bytes, mimetype: "application/pdf", fileName: "big.pdf" });
      } else if (text === "link") {
        await client.message.send(chat, { type: "text", text: `see ${env("ZAPO_LINK_URL")}`, linkPreview: true });
      } else {
        await client.message.send(chat, { conversation: `re: ${text}` });
      }
      say(`replied ${text}`);
      if (text !== "bye") return;
      await client.disconnect();
      say("disconnected");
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
