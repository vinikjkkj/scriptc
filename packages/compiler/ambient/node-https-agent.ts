/* https.Agent as program code: the Agent half of Node 24.15's lib/https.js. It joins only a program that uses https.Agent, so
 * that the pool of a plain http agent links no TLS. */
import * as https from "node:https";
import * as tls from "node:tls";
import { scHttpAgentName, Agent } from "./node-http-agent.js";

function dialTls(options: any): any {
  return tls.connect(options);
}

export class HttpsAgent extends Agent {
  maxCachedSessions: any;
  _sessionCache: any;
  scSecureAgentPort: any;

  constructor(options?: any) {
    const merged: any = Object.assign({}, options);
    merged.defaultPort ??= 443;
    merged.protocol ??= "https:";
    super(merged);
    this.maxCachedSessions = this.options.maxCachedSessions;
    if (this.maxCachedSessions === undefined) this.maxCachedSessions = 100;
    const cache: any = {};
    this.scSecureAgentPort = true;
    cache.map = {};
    cache.list = [];
    this._sessionCache = cache;
  }

  createConnection(a0: any, a1?: any, a2?: any): any {
    let options: any;
    let cb: any;
    if (a0 !== null && typeof a0 === "object") options = a0;
    else if (a1 !== null && typeof a1 === "object") options = Object.assign({}, a1);
    else if (a2 === null || typeof a2 !== "object") options = {};
    else options = Object.assign({}, a2);
    if (typeof a0 === "number") options.port = a0;
    if (typeof a1 === "string") options.host = a1;
    if (typeof a2 === "function") cb = a2;
    else if (a2 === undefined && typeof a1 === "function") cb = a1;

    if (options._agentKey) {
      const session: any = this._getSession(options._agentKey);
      if (session) {
        const resumed: any = {};
        resumed.session = session;
        options = Object.assign(resumed, options);
      }
    }

    const socket: any = dialTls(options);

    if (options._agentKey) {
      const key: any = options._agentKey;
      socket.on("session", (session: any) => {
        this._cacheSession(key, session);
      });
      socket.once("close", (err: any) => {
        if (err) this._evictSession(key);
      });
    }
    return socket;
  }

  getName(options: any = {}): any {
    return scHttpsAgentName(options);
  }

  _getSession(key: any): any {
    return this._sessionCache.map[key];
  }

  _cacheSession(key: any, session: any): void {
    if (this.maxCachedSessions === 0) return;
    if (this._sessionCache.map[key]) {
      this._sessionCache.map[key] = session;
      return;
    }
    if (this._sessionCache.list.length >= this.maxCachedSessions) {
      const oldKey: any = this._sessionCache.list.shift();
      delete this._sessionCache.map[oldKey];
    }
    this._sessionCache.list.push(key);
    this._sessionCache.map[key] = session;
  }

  _evictSession(key: any): void {
    const index: number = this._sessionCache.list.indexOf(key);
    if (index === -1) return;
    this._sessionCache.list.splice(index, 1);
    delete this._sessionCache.map[key];
  }
}

/* `v instanceof https.Agent` when this port is in the program. */
export function scIsHttpsAgent(v: any): boolean {
  return v instanceof https.Agent || (typeof v === "object" && v !== null && v.scSecureAgentPort === true);
}

/** https.Agent.prototype.getName, likewise a function of the options alone. */
export function scHttpsAgentName(options: any): any {
  let name: string = String(scHttpAgentName(options));
  name += ":";
  if (options.ca) name += options.ca;
  name += ":";
  if (options.cert) name += options.cert;
  name += ":";
  if (options.clientCertEngine) name += options.clientCertEngine;
  name += ":";
  if (options.ciphers) name += options.ciphers;
  name += ":";
  if (options.key) name += options.key;
  name += ":";
  if (options.pfx) name += options.pfx;
  name += ":";
  if (options.rejectUnauthorized !== undefined) name += options.rejectUnauthorized;
  name += ":";
  if (options.servername && options.servername !== options.host) name += options.servername;
  name += ":";
  if (options.minVersion) name += options.minVersion;
  name += ":";
  if (options.maxVersion) name += options.maxVersion;
  name += ":";
  if (options.secureProtocol) name += options.secureProtocol;
  name += ":";
  if (options.crl) name += options.crl;
  name += ":";
  if (options.honorCipherOrder !== undefined) name += options.honorCipherOrder;
  name += ":";
  if (options.ecdhCurve) name += options.ecdhCurve;
  name += ":";
  if (options.dhparam) name += options.dhparam;
  name += ":";
  if (options.secureOptions !== undefined) name += options.secureOptions;
  name += ":";
  if (options.sessionIdContext) name += options.sessionIdContext;
  name += ":";
  if (options.sigalgs) name += JSON.stringify(options.sigalgs);
  name += ":";
  if (options.privateKeyIdentifier) name += options.privateKeyIdentifier;
  name += ":";
  if (options.privateKeyEngine) name += options.privateKeyEngine;
  return name;
}
