// What zapo-js 1.14 adds and a program can reach offline, through its public exports only, RUN beside Node: ML-KEM
// (1024 and 512), PQXDH sessions between in-memory stores, the coex parsers, errors and constants, the plaintext media
// resolver and the checks of a scheduled send. Not reachable offline: the sealed stanza of a scheduled send (it needs a
// connection), the hosted pairing decision and pair-device errors (not exported).
//   zapo-pq                     the deterministic part: every line must equal Node's
//   zapo-pq init <out>          build the parties, talk, leave messages in flight, write the whole state to <out>
//   zapo-pq step <in> <out>     restore the state, open what is in flight, answer, leave new messages, write <out>
// init and step print no random value, so run-compare.sh can cross them: state written by one implementation is
// continued by the other and every output must stay equal. Keys and ciphertexts in the state come from the program.
import { readFileSync, writeFileSync } from "node:fs";
import {
  WA_COEX_ENTRYPOINTS,
  WA_COEX_HISTORY_DEFAULTS,
  WA_COEX_PRODUCT_SURFACES,
  WaClient,
  WaCoexError,
  WaCoexSmbTokenError,
  WaMetaGraphError,
  createNoopLogger,
  createStore,
  isCoexProviderQr,
  parseCoexPairingString,
  parseCoexProviderQr,
  resolvePlaintextMediaPayload,
} from "zapo-js";
import {
  X25519,
  generateKem512KeyPair,
  generateKemKeyPair,
  isMlKem512Supported,
  isMlKemSupported,
  kem512Decapsulate,
  kem512Encapsulate,
  kemDecapsulate,
  kemEncapsulate,
  xeddsaSign,
} from "zapo-js/crypto";
import {
  SignalProtocol,
  decodeSignalSessionRecord,
  encodeSignalSessionRecord,
  generatePreKeyPair,
  generateRegistrationInfo,
  generateSignedPreKey,
} from "zapo-js/signal";
import type { SignalAddress, SignalPreKeyBundle } from "zapo-js/signal";
import { WaIdentityMemoryStore, WaPreKeyMemoryStore, WaSessionMemoryStore, WaSignalMemoryStore } from "zapo-js/store";

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
const unb64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "base64"));
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString("utf8");
const utf8 = (value: string): Uint8Array => new Uint8Array(Buffer.from(value, "utf8"));
const same = (a: Uint8Array, b: Uint8Array): boolean => Buffer.from(a).equals(Buffer.from(b));

function threw(label: string, run: () => void): void {
  try {
    run();
    console.log(label, "no error");
  } catch (error) {
    console.log(label, "threw", (error as Error).message.slice(0, 200));
  }
}

// ---------------------------------------------------------------- KEM

// ML-KEM vectors written by zapo-js 1.14.0 on Node 24.15.0 (generateKemKeyPair, kemEncapsulate and the 512 pair).
const kemVectors = {
  priv: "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",
  ct: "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",
  ss: "ec1f2acb9b9a9da1d8f2b3a23d2be03b892a6e418a4150541b956f391ff307b0",
  priv512: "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",
  ct512: "kJi6TBX91hJyJdb1U57ml2wQD8HHWsHu8F+Ucd3Eh+1chpO9SeJETo0fC6vqD7ewBr/nyLECoMrrcqN1jXwZeSJ4JvrXKZR83VG/OM27m6mVz3xv6Sciud6Xg44+bsHwUI2bhrUxl8VzWgvS0wf7nda+aGjuOG+rlkpWsrlZFRiLA0C80eJBKFWlhSF4YlZ4zHJJpPk8xsdoZMBK2x+fdukyjyo/lv3+sGWOwYPp29DPYzy/j/yub3zqR1NO664R0wmBz9SkuKDq65PMuzlJZcrL25A/TeiE5Bry+h4W6eslMLeUcfUY2/ftf80DOLIdu8PkyX3W84YdPxfaUkUgncF99dpWAGbrmNedDMuhvV6TB2YO9CNO5d/n9zimV9OZBXPIb83RCbgnOjWpIEhgIT53oUg3jX7nOw1xOZ3fEQ8XrXZaqGrt1KZv5hejb79CXTSn0DfsS0s7HZvZJB/k/0BCLmBLIiSl51TTGqV7rgDay0wplGsoe7N8VSOq9/LnHpiVVQhVHW515q4eGKBnT0JSv/TnpUh90BRRKXbUFeGIE+GR/MQt1dxhljSpipS5Ud/vg9CXmIqMlVZwzIOyaOHfJ01aAfLtITLokOudBRNdNA8wgDnzog7QmqSpvnMueo9DxrvGtNDNblMPZgp3Zl6moqBdryTJiJEVZidpyuPeRBHp8+Mu95nDFbSO+WxadZ2VIubdkSQ217hlKzCT1a8gf9EWcUB2/E36WkKd/MBZp6ObczQw+iMZQdEF0gXDLKe+F/Wq8EABwmPyQWNpxAKG/RYDGabvWLrdlwf0d5qjx4t2T4Db0868FW/aOh2NO0DaP3rWpsz+HZSR6wEtTp0X2UTE3ckBzrmTwoXCrTfwEeBsFgPcHjnob6rY+zYl2HUG1uzKO0L/yVye31ZTA5FZsni3Uv6tXiOxllFzGWQoTHQ4IDAchhd3IUcgEoafO6Nzv7dKsDpBCh5oLRQsASYSVozSbY710YKqFtThkG7f6v0Ur/1o98dJXIldj+eD",
  ss512: "6556c16fd64d9e1bb3e93165064531403828554874cf039d5f87fdb9001d2f19",
};

async function kem(): Promise<void> {
  console.log("supported", isMlKemSupported(), isMlKem512Supported());
  const pair = await generateKemKeyPair();
  const small = await generateKem512KeyPair();
  console.log("sizes", pair.pubKey.length, pair.privKey.length, small.pubKey.length, small.privKey.length);
  const sent = kemEncapsulate(pair.pubKey);
  const sent512 = kem512Encapsulate(small.pubKey);
  console.log("ct", sent.ciphertext.length, sent.sharedSecret.length, sent512.ciphertext.length, sent512.sharedSecret.length);
  console.log("round", same(kemDecapsulate(pair.privKey, sent.ciphertext), sent.sharedSecret), same(kem512Decapsulate(small.privKey, sent512.ciphertext), sent512.sharedSecret));

  // fixed vectors made by Node: the shared secret, and the implicit-rejection secret of a corrupted ciphertext
  const v = kemVectors;
  console.log("vector1024", hex(kemDecapsulate(unb64(v.priv), unb64(v.ct))) === v.ss);
  console.log("vector512", hex(kem512Decapsulate(unb64(v.priv512), unb64(v.ct512))) === v.ss512);
  const bad = unb64(v.ct);
  bad[10] = bad[10]! ^ 1;
  const bad512 = unb64(v.ct512);
  bad512[10] = bad512[10]! ^ 1;
  console.log("reject1024", hex(kemDecapsulate(unb64(v.priv), bad)));
  console.log("reject512", hex(kem512Decapsulate(unb64(v.priv512), bad512)));

  threw("short public", () => void kemEncapsulate(new Uint8Array(1567)));
  threw("long public", () => void kemEncapsulate(new Uint8Array(1569)));
  threw("short public 512", () => void kem512Encapsulate(new Uint8Array(799)));
  threw("1024 key as 512", () => void kem512Encapsulate(pair.pubKey));
  threw("short ciphertext", () => void kemDecapsulate(pair.privKey, new Uint8Array(1567)));
  threw("short ciphertext 512", () => void kem512Decapsulate(small.privKey, new Uint8Array(767)));
  threw("short private", () => void kemDecapsulate(new Uint8Array(10), sent.ciphertext));
}

// ---------------------------------------------------------------- PQ sessions

interface Party {
  readonly signal: WaSignalMemoryStore;
  readonly preKey: WaPreKeyMemoryStore;
  readonly session: WaSessionMemoryStore;
  readonly identity: WaIdentityMemoryStore;
  readonly protocol: SignalProtocol;
}

function newParty(): Party {
  const signal = new WaSignalMemoryStore();
  const preKey = new WaPreKeyMemoryStore();
  const session = new WaSessionMemoryStore();
  const identity = new WaIdentityMemoryStore();
  const protocol = new SignalProtocol({ signal, preKey, session, identity }, createNoopLogger());
  return { signal, preKey, session, identity, protocol };
}

const pq = (user: string): SignalAddress => ({ user, server: "lid_pq", device: 0 });
const classic = (user: string): SignalAddress => ({ user, server: "lid", device: 0 });

async function register(party: Party): Promise<void> {
  await party.signal.setRegistrationInfo(await generateRegistrationInfo());
}

interface KeyState {
  readonly id: number;
  readonly pub: string;
  readonly priv: string;
  readonly signature: string;
  readonly lastResort: boolean;
}

/** Publishes a bundle for `party`: a signed pre-key once, a Kyber pre-key and maybe a one-time key of the given ids. */
async function bundle(party: Party, id: number, oneTime: boolean, lastResort: boolean): Promise<SignalPreKeyBundle> {
  const registration = (await party.signal.getRegistrationInfo())!;
  const identityKey = registration.identityKeyPair;
  let signed = await party.signal.getSignedPreKey();
  if (signed === null) {
    signed = await generateSignedPreKey(1, identityKey.privKey);
    await party.signal.setSignedPreKey(signed);
  }
  const keyPair = await generateKemKeyPair();
  const signature = await xeddsaSign(identityKey.privKey, keyPair.pubKey);
  await party.preKey.putKyberPreKeys([{ keyId: id, keyPair, signature, lastResort }]);
  const base = {
    regId: registration.registrationId,
    identity: identityKey.pubKey,
    signedKey: { id: signed.keyId, publicKey: signed.keyPair.pubKey, signature: signed.signature },
    kyberKey: { id, publicKey: keyPair.pubKey, signature },
  };
  if (!oneTime) return base;
  const one = await generatePreKeyPair(id);
  await party.preKey.putPreKey(one);
  return { ...base, oneTimeKey: { id: one.keyId, publicKey: one.keyPair.pubKey } };
}

interface Flight {
  readonly to: string;
  readonly from: string;
  readonly type: "msg" | "pkmsg";
  readonly ciphertext: string;
}

async function post(from: Party, fromName: string, toName: string, body: string): Promise<Flight> {
  const sent = await from.protocol.encryptMessage(pq(toName), utf8(body));
  return { to: toName, from: fromName, type: sent.type, ciphertext: b64(sent.ciphertext) };
}

async function open(to: Party, flight: Flight): Promise<string> {
  return text(await to.protocol.decryptMessage(pq(flight.from), { type: flight.type, ciphertext: unb64(flight.ciphertext) }));
}

async function deliver(from: Party, fromName: string, to: Party, toName: string, body: string): Promise<void> {
  const flight = await post(from, fromName, toName, body);
  console.log(fromName, "->", toName, flight.type, await open(to, flight));
}

interface PartyState {
  registrationId: number;
  identityPub: string;
  identityPriv: string;
  signed: { id: number; pub: string; priv: string; signature: string } | null;
  oneTime: { id: number; pub: string; priv: string }[];
  kyber: KeyState[];
  sessions: { user: string; record: string }[];
  identities: { user: string; key: string }[];
}

const peers = ["alice", "bob", "carol", "dave1", "dave2", "dave3"];

async function save(party: Party): Promise<PartyState> {
  const registration = (await party.signal.getRegistrationInfo())!;
  const signed = await party.signal.getSignedPreKey();
  const state: PartyState = {
    registrationId: registration.registrationId,
    identityPub: b64(registration.identityKeyPair.pubKey),
    identityPriv: b64(registration.identityKeyPair.privKey),
    signed: signed === null ? null : { id: signed.keyId, pub: b64(signed.keyPair.pubKey), priv: b64(signed.keyPair.privKey), signature: b64(signed.signature) },
    oneTime: [],
    kyber: [],
    sessions: [],
    identities: [],
  };
  for (let id = 1; id <= 8; id += 1) {
    const one = await party.preKey.getPreKeyById(id);
    if (one !== null) state.oneTime.push({ id, pub: b64(one.keyPair.pubKey), priv: b64(one.keyPair.privKey) });
    const kyber = await party.preKey.getKyberPreKeyById(id);
    if (kyber !== null) state.kyber.push({ id, pub: b64(kyber.keyPair.pubKey), priv: b64(kyber.keyPair.privKey), signature: b64(kyber.signature), lastResort: kyber.lastResort === true });
  }
  for (const user of peers) {
    const record = await party.session.getSession(pq(user));
    if (record !== null) state.sessions.push({ user, record: b64(encodeSignalSessionRecord(record)) });
    const key = await party.identity.getRemoteIdentity(classic(user));
    if (key !== null) state.identities.push({ user, key: b64(key) });
  }
  return state;
}

async function load(state: PartyState): Promise<Party> {
  const party = newParty();
  await party.signal.setRegistrationInfo({ registrationId: state.registrationId, identityKeyPair: { pubKey: unb64(state.identityPub), privKey: unb64(state.identityPriv) } });
  const signed = state.signed;
  if (signed !== null) await party.signal.setSignedPreKey({ keyId: signed.id, keyPair: { pubKey: unb64(signed.pub), privKey: unb64(signed.priv) }, signature: unb64(signed.signature) });
  for (const one of state.oneTime) await party.preKey.putPreKey({ keyId: one.id, keyPair: { pubKey: unb64(one.pub), privKey: unb64(one.priv) } });
  for (const kyber of state.kyber) {
    await party.preKey.putKyberPreKeys([{ keyId: kyber.id, keyPair: { pubKey: unb64(kyber.pub), privKey: unb64(kyber.priv) }, signature: unb64(kyber.signature), lastResort: kyber.lastResort }]);
  }
  for (const item of state.sessions) await party.session.setSession(pq(item.user), decodeSignalSessionRecord(unb64(item.record)));
  for (const item of state.identities) await party.identity.setRemoteIdentity(classic(item.user), unb64(item.key));
  return party;
}

interface State {
  stage: number;
  alice: PartyState;
  bob: PartyState;
  senders: { name: string; party: PartyState }[];
  flights: Flight[];
}

async function keyReport(party: Party, id: number): Promise<string> {
  return `kyber${id} ${(await party.preKey.getKyberPreKeyById(id)) === null ? "spent" : "kept"} onetime${id} ${(await party.preKey.getPreKeyById(id)) === null ? "spent" : "kept"}`;
}

/** A new sender opens a PQ session against a fresh bundle and leaves its first message in flight (a pkmsg). */
async function newSender(bob: Party, name: string, id: number, lastResort: boolean): Promise<{ party: Party; flight: Flight }> {
  const party = newParty();
  await register(party);
  const offered = await bundle(bob, id, !lastResort, lastResort);
  const record = await party.protocol.establishOutgoingSession(pq("bob"), offered);
  console.log("session", name, "version", record.version);
  return { party, flight: await post(party, name, "bob", `first of ${name}`) };
}

async function init(out: string): Promise<void> {
  const alice = newParty();
  const bob = newParty();
  await register(alice);
  await register(bob);
  const offered = await bundle(bob, 1, true, false);
  const record = await alice.protocol.establishOutgoingSession(pq("bob"), offered);
  console.log("session alice version", record.version);
  await deliver(alice, "alice", bob, "bob", "m1");
  console.log(await keyReport(bob, 1));
  await deliver(bob, "bob", alice, "alice", "r1");
  for (let round = 2; round <= 4; round += 1) {
    await deliver(alice, "alice", bob, "bob", `m${round}a`);
    await deliver(alice, "alice", bob, "bob", `m${round}b`);
    await deliver(bob, "bob", alice, "alice", `r${round}`);
  }
  const flights: Flight[] = [];
  for (const body of ["a1", "a2", "a3"]) flights.push(await post(alice, "alice", "bob", body));
  flights.push(await post(bob, "bob", "alice", "b1"));
  const carol = await newSender(bob, "carol", 2, true);
  flights.push(carol.flight);
  const state: State = { stage: 1, alice: await save(alice), bob: await save(bob), senders: [{ name: "carol", party: await save(carol.party) }], flights };
  writeFileSync(out, JSON.stringify(state));
  console.log("in flight", flights.length);
}

async function step(input: string, out: string): Promise<void> {
  const state = JSON.parse(readFileSync(input, "utf8")) as State;
  const alice = await load(state.alice);
  const bob = await load(state.bob);
  const senders = new Map<string, Party>();
  for (const item of state.senders) senders.set(item.name, await load(item.party));
  const who = (name: string): Party => (name === "alice" ? alice : name === "bob" ? bob : senders.get(name)!);
  const stage = state.stage;
  console.log("stage", stage, "in flight", state.flights.length);
  // out of order: the last first, then the rest
  const order = state.flights.map((_, index) => index).sort((a, b) => (a === 2 ? -1 : b === 2 ? 1 : a - b));
  for (const index of order) {
    const flight = state.flights[index]!;
    try {
      console.log("open", flight.from, "->", flight.to, flight.type, await open(who(flight.to), flight));
    } catch (error) {
      console.log("open", flight.from, "->", flight.to, flight.type, "failed", (error as Error).message.slice(0, 120));
    }
  }
  console.log(await keyReport(bob, 2));
  for (const [name, party] of senders) {
    await deliver(bob, "bob", party, name, `reply to ${name} at ${stage}`);
    await deliver(party, name, bob, "bob", `${name} again at ${stage}`);
  }
  await deliver(bob, "bob", alice, "alice", `s${stage} r1`);
  await deliver(alice, "alice", bob, "bob", `s${stage} m1`);
  await deliver(bob, "bob", alice, "alice", `s${stage} r2`);
  await deliver(alice, "alice", bob, "bob", `s${stage} m2`);
  const flights: Flight[] = [];
  for (const body of ["a1", "a2", "a3"]) flights.push(await post(alice, "alice", "bob", `s${stage} ${body}`));
  flights.push(await post(bob, "bob", "alice", `s${stage} b1`));
  const name = `dave${stage}`;
  const dave = await newSender(bob, name, 2 + stage, false);
  flights.push(dave.flight);
  senders.set(name, dave.party);
  const kept: State["senders"] = [];
  for (const [sender, party] of senders) kept.push({ name: sender, party: await save(party) });
  const next: State = { stage: stage + 1, alice: await save(alice), bob: await save(bob), senders: kept, flights };
  writeFileSync(out, JSON.stringify(next));
  console.log("in flight", flights.length);
}

// ---------------------------------------------------------------- coex and the media resolver

function varint(value: number): number[] {
  const out: number[] = [];
  let rest = value;
  while (rest > 127) {
    out.push((rest % 128) + 128);
    rest = Math.floor(rest / 128);
  }
  out.push(rest);
  return out;
}

function field(number: number, value: string | number[] | number): number[] {
  if (typeof value === "number") return [...varint(number * 8), ...varint(value)];
  const bytes = typeof value === "string" ? Array.from(utf8(value)) : value;
  return [...varint(number * 8 + 2), ...varint(bytes.length), ...bytes];
}

function providerQr(bytes: number[]): string {
  return `HOSTED_${Buffer.from(new Uint8Array(bytes)).toString("base64")}`;
}

function show(label: string, run: () => string): void {
  try {
    console.log(label, run());
  } catch (error) {
    console.log(label, "threw", (error as Error).message.slice(0, 200));
  }
}

const optional = (bytes: Uint8Array | undefined): string => (bytes === undefined ? "-" : hex(bytes));

function qr(value: string): string {
  return JSON.stringify(parseCoexProviderQr(value));
}

function pairing(value: string): string {
  const p = parseCoexPairingString(value);
  return [p.ref, hex(p.noisePublicKey), hex(p.identityPublicKey), hex(p.advSecretKey), p.platform, p.refCert, p.onboardingVariant ?? "-"].join(" ");
}

function media(message: Parameters<typeof resolvePlaintextMediaPayload>[0]): string {
  const m = resolvePlaintextMediaPayload(message);
  if (m === null) return "null";
  return [m.mediaType, m.directPath ?? "-", m.url ?? "-", optional(m.fileSha256), m.mimetype ?? "-", m.fileLength ?? "-"].join(" ");
}

function coex(): void {
  console.log("constants", JSON.stringify(WA_COEX_ENTRYPOINTS), JSON.stringify(WA_COEX_HISTORY_DEFAULTS), JSON.stringify(WA_COEX_PRODUCT_SURFACES));
  const full = [
    ...field(1, "nonce-1"),
    ...field(2, "signed data ção"),
    ...field(3, 2),
    ...field(4, [...field(1, "session-9"), ...field(2, 1)]),
    ...field(5, [...field(1, 1234567), ...field(2, "provider")]),
  ];
  console.log("isQr", isCoexProviderQr(providerQr(full)), isCoexProviderQr("  HOSTED_x"), isCoexProviderQr("ref,a,b"));
  show("qr full", () => qr(providerQr(full)));
  show("qr minimal", () => qr(`  ${providerQr([...field(1, "n"), ...field(2, "s")])}\n`));
  show("qr no nonce", () => qr(providerQr(field(2, "s"))));
  show("qr no data", () => qr(providerQr(field(1, "n"))));
  show("qr bad utf8", () => qr(providerQr([...field(1, [255, 254]), ...field(2, "s")])));
  show("qr truncated", () => qr(providerQr([10, 50, 1])));
  show("qr bad base64", () => qr("HOSTED_@@@"));
  show("qr no prefix", () => qr("abc"));

  const key = (seed: number): string => Buffer.from(new Uint8Array(32).fill(seed)).toString("base64");
  const tail = `${key(1)},${key(2)},${key(3)}`;
  show("pair bare", () => pairing(`ref-1,${tail},j,cert`));
  show("pair capi", () => pairing(`CAPI_ref,with,commas,${tail},j,cert`));
  show("pair variant", () => pairing(`CAPI-7_ref,${tail},j,cert`));
  for (const platform of ["1", "J", "0", "jj", "CLOUD_API"]) show(`pair platform ${platform}`, () => pairing(`ref,${tail},${platform},cert`));
  show("pair bad prefix", () => pairing(`CAPIx_ref,${tail},j,cert`));
  show("pair few parts", () => pairing("a,b,c"));
  show("pair empty ref", () => pairing(`,${tail},j,cert`));
  show("pair empty cert", () => pairing(`ref,${tail},j,`));
  show("pair short key", () => pairing(`ref,AAAA,${key(2)},${key(3)},j,cert`));

  const failed = new WaCoexError("pairing_failed", "nope", { iqCode: 409, retryTimestampSeconds: 1700000000 });
  console.log("error", failed.name, failed.message, failed.code, failed.iqCode, failed.retryTimestampSeconds, JSON.stringify(failed));
  const plain = new WaCoexError("not_business_primary", "plain");
  console.log("error", plain.name, plain.message, plain.code, plain.iqCode, JSON.stringify(plain));
  const token = new WaCoexSmbTokenError("timeout" as never, "token", 500);
  console.log("error", token.name, token.message, token.code, token.iqCode);
  const graph = new WaMetaGraphError("http" as never, "graph", { httpStatus: 400 });
  console.log("error", graph.name, graph.message, graph.code, graph.httpStatus, graph.errorCode, graph.errors.length);
  show("media none", () => media(undefined));
  show("media text", () => media({ conversation: "x" }));
  show("media image", () => media({ imageMessage: { directPath: "/m1/x", mimetype: "image/jpeg", fileSha256: new Uint8Array(32).fill(5), fileLength: 10 } }));
  show("media url", () => media({ videoMessage: { url: "https://mmg.whatsapp.net/v/x", mimetype: "video/mp4" } }));
  show("media encrypted", () => media({ imageMessage: { directPath: "/m1/x", mediaKey: new Uint8Array(32).fill(1) } }));
}

// ---------------------------------------------------------------- a scheduled send: its checks, and what the client reports before it needs a connection

async function scheduled(): Promise<void> {
  // A closed port: the client loads its credentials from the store and never reaches a server.
  const store = createStore();
  const options = { store, sessionId: "pq", connectTimeoutMs: 500, chatSocketUrls: ["ws://127.0.0.1:9/ws/chat"] };
  const first = new WaClient(options, createNoopLogger());
  await first.connect().catch(() => {});
  await first.disconnect().catch(() => {});
  const auth = store.session("pq").auth;
  const credentials = (await auth.load())!;
  await auth.save({ ...credentials, meJid: "5511999999999:1@s.whatsapp.net", meLid: "100000000000009:1@lid" });
  const client = new WaClient(options, createNoopLogger());
  await client.connect().catch(() => {});
  client.on("message_send", (event) => {
    console.log("event", event.to, JSON.stringify(Object.keys(event.message).sort()));
  });
  const to = "100000000000001@lid";
  const later = Math.floor(Date.now() / 1000) + 3600;
  const attempt = async (label: string, run: () => Promise<unknown>): Promise<void> => {
    try {
      await run();
      console.log(label, "sent");
    } catch (error) {
      console.log(label, (error as Error).message.slice(0, 160));
    }
  };
  await attempt("scheduled", () => client.message.send(to, "hi later", { scheduleAt: later, revealKeyId: "reveal-1" }));
  await attempt("in the past", () => client.message.send(to, "hi", { scheduleAt: 1000 }));
  await attempt("milliseconds", () => client.message.send(to, "hi", { scheduleAt: later * 1000 }));
  await attempt("fraction", () => client.message.send(to, "hi", { scheduleAt: later + 0.5 }));
  await attempt("key without time", () => client.message.send(to, "hi", { revealKeyId: "reveal-2" }));
  await attempt("empty key", () => client.message.send(to, "hi", { scheduleAt: later, revealKeyId: "" }));
  await attempt("newsletter", () => client.message.send("120363000000000000@newsletter", "hi", { scheduleAt: later }));
  await attempt("view once", () => client.message.send(to, "hi", { scheduleAt: later, viewOnce: true }));
  await attempt("unschedule", () => client.message.send(to, { type: "unschedule", target: { id: "3EB0X", remoteJid: to, fromMe: true }, revealKeyId: "reveal-1" }));
  await client.disconnect().catch(() => {});
}

async function main(): Promise<void> {
  const [mode, first, second] = process.argv.slice(2);
  if (mode === "init") return init(first!);
  if (mode === "step") return step(first!, second!);
  console.log("x25519", (await X25519.generateKeyPair()).pubKey.length);
  await kem();
  coex();
  await scheduled();
}
void main();
