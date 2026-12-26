// The complete zapo-js client's send path up to the point where it needs a connection: every option that puts a contextInfo on the message.
import { WaClient, createNoopLogger, createStore } from "zapo-js";

// A closed port: the client loads its credentials from the store and never reaches a server.
const store = createStore();
const options = { store, sessionId: "ctx", connectTimeoutMs: 500, chatSocketUrls: ["ws://127.0.0.1:9/ws/chat"] };
async function registered(): Promise<WaClient> {
  const first = new WaClient(options, createNoopLogger());
  await first.connect().catch(() => {});
  await first.disconnect().catch(() => {});
  const auth = store.session("ctx").auth;
  const credentials = await auth.load();
  if (credentials === null) throw new Error("no credentials");
  await auth.save({ ...credentials, meJid: "5511999999999:1@s.whatsapp.net", meLid: "100000000000009:1@lid" });
  const second = new WaClient(options, createNoopLogger());
  await second.connect().catch(() => {});
  return second;
}
const to = "100000000000001@lid";
const quoted = { id: "3EB0QUOTED", remoteJid: to, fromMe: false, message: { conversation: "earlier" } };

async function attempt(label: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
    console.log(label, "sent");
  } catch (error) {
    console.log(label, (error as Error).message.slice(0, 160));
  }
}

async function main(): Promise<void> {
  const client = await registered();
  await attempt("plain", () => client.message.send(to, "hi"));
  await attempt("mentions", () => client.message.send(to, "hi", { mentions: [to] }));
  await attempt("quote", () => client.message.send(to, "hi", { quote: quoted }));
  await attempt("forward", () => client.message.send(to, "hi", { forward: true }));
  await attempt("expiration", () => client.message.send(to, "hi", { expirationSeconds: 86400 }));
  await attempt("newsletter", () => client.message.send("120363000000000000@newsletter", "hi", { mentions: [to] }));
  await client.disconnect().catch(() => {});
}
void main();
