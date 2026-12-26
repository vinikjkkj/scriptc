/* A run-time options record carries whatever keys the program built, and the walker of net.connect / tls.connect
 * skips the ones it does not look up. So every member @types/node declares for a connection is classified here, per
 * walker, and a member nobody has classified fails: a `blockList` that was never looked up connected to the
 * addresses it forbids. */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, test } from "vitest";

const types = dirname(createRequire(import.meta.url).resolve("@types/node/package.json"));
const runtime = join(import.meta.dirname, "../../runtime/src");

function members(file: string, name: string): string[] {
  const text = readFileSync(join(types, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  const body = new RegExp(`interface ${name}\\b[^{]*\\{([\\s\\S]*?)\\n    \\}`).exec(text);
  if (body === null) throw new Error(`no interface ${name} in ${file}`);
  return [...body[1]!.matchAll(/^        (\w+)\??\s*[:(]/gm)].map((m) => m[1]!);
}

interface Walker {
  declared: string[];
  /** Carried out as Node does. */
  handled: string[];
  /** Refused by name when a value asks for it. */
  refused: string[];
  /** Nothing Node does with it changes what a client observes here. */
  ignored: string[];
  source: string;
}

const net: Walker = {
  declared: ["SocketConstructorOpts", "TcpSocketConnectOpts", "TcpNetConnectOpts"].flatMap((n) => members("net.d.ts", n)),
  handled: ["allowHalfOpen", "autoSelectFamily", "autoSelectFamilyAttemptTimeout", "blockList", "family", "hints", "host", "keepAlive",
    "keepAliveInitialDelay", "localAddress", "localPort", "lookup", "noDelay", "port", "timeout"],
  refused: ["fd", "handle", "onread", "signal", "typeOfService"],
  // read by the Socket constructor only beside `fd`
  ignored: ["readable", "writable"],
  source: "scr_net.c",
};

const tls: Walker = {
  declared: ["ConnectionOptions", "SecureContextOptions", "CommonConnectionOptions"].flatMap((n) => members("tls.d.ts", n)),
  handled: ["ALPNProtocols", "ca", "cert", "checkServerIdentity", "ciphers", "host", "key", "lookup", "maxVersion",
    "minVersion", "passphrase", "path", "port", "rejectUnauthorized", "secureContext", "servername", "session", "socket",
    "timeout"],
  refused: ["allowPartialTrustChain", "certificateCompression", "clientCertEngine", "crl", "dhparam", "ecdhCurve",
    "enableTrace", "honorCipherOrder", "minDHSize", "pfx", "privateKeyEngine", "privateKeyIdentifier", "pskCallback",
    "requestOCSP", "secureOptions", "secureProtocol", "sessionIdContext", "sigalgs", "ticketKeys"],
  // server-side members, and the session cache's lifetime
  ignored: ["ALPNCallback", "requestCert", "SNICallback", "sessionTimeout"],
  source: "scr_tls.c",
};

describe.each([["net.connect", net], ["tls.connect", tls]] as const)("the members of a run-time %s record", (_, w) => {
  const classified = [...w.handled, ...w.refused, ...w.ignored];

  test("are all classified, once each", () => {
    expect(w.declared.length).toBeGreaterThan(10);
    expect([...new Set(w.declared)].filter((m) => !classified.includes(m))).toEqual([]);
    expect(classified.filter((m, i) => classified.indexOf(m) !== i)).toEqual([]);
  });

  test("that are handled or refused are looked up by the walker", () => {
    const source = readFileSync(join(runtime, w.source), "utf8");
    expect([...w.handled, ...w.refused].filter((m) => !source.includes(`"${m}"`))).toEqual([]);
  });
});
