/* http.Agent and https.Agent for a program that EXTENDS them: Node 24.15's lib/_http_agent.js and the Agent half of
 * lib/https.js, compiled as part of the program. `new http.Agent()` does not come here (it stays the native handle). */
import { EventEmitter } from "node:events";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as tls from "node:tls";


function withCode(error: any, code: string): any {
  error.code = code;
  return error;
}

/* Node's onkeylog reads the socket from `this`; each socket gets its own listener here */
function attachKeylog(agent: any, socket: any): void {
  socket.on("keylog", (keylog: any) => {
    agent.emit("keylog", keylog, socket);
  });
}

function invalidValue(name: string, value: any, allowed: string): any {
  const error = new TypeError(`The argument '${name}' must be one of: ${allowed}. Received '${value}'`);
  return withCode(error, "ERR_INVALID_ARG_VALUE");
}

function calculateServerName(options: any, req: any): any {
  let servername: any = options.host;
  const hostHeader: any = req.getHeader("host");
  if (hostHeader) {
    const h = String(hostHeader);
    if (h[0] === "[") {
      const index = h.indexOf("]");
      servername = index === -1 ? h : h.substring(1, index);
    } else {
      servername = h.split(":", 1)[0];
    }
  }
  if (net.isIP(String(servername))) servername = "";
  return servername;
}

function normalizeServerName(options: any, req: any): void {
  if (!options.servername && options.servername !== "") options.servername = calculateServerName(options, req);
}

function freeSocketErrorListener(this: any): void {
  this.destroy();
  this.emit("agentRemove");
}

function installListeners(agent: Agent, s: any, options: any): void {
  function onFree(): void {
    agent.emit("free", s, options);
  }
  s.on("free", onFree);
  function onClose(): void {
    agent.totalSocketCount--;
    agent.removeSocket(s, options);
  }
  s.on("close", onClose);
  function onTimeout(): void {
    const sockets: any = agent.freeSockets;
    if (Object.keys(sockets).some((name) => sockets[name].includes(s))) s.destroy();
  }
  s.on("timeout", onTimeout);
  function onRemove(): void {
    agent.totalSocketCount--;
    agent.removeSocket(s, options);
    s.removeListener("close", onClose);
    s.removeListener("free", onFree);
    s.removeListener("timeout", onTimeout);
    s.removeListener("agentRemove", onRemove);
  }
  s.on("agentRemove", onRemove);
  const onKeylog: any = agent.onKeylogHandler;
  if (onKeylog) attachKeylog(agent, s);
}

function handleSocketAfterProxy(err: any, req: any): void {
  if (err.code === "ERR_PROXY_TUNNEL") {
    if (err.proxyTunnelTimeout) req.emit("timeout");
    req.emit("error", err);
  }
}

function setRequestSocket(agent: Agent, req: any, socket: any): void {
  socket._httpMessage = req;
  req.onSocket(socket);
  const agentTimeout: any = agent.options.timeout || 0;
  if (req.timeout === undefined || req.timeout === agentTimeout) return;
  socket.setTimeout(req.timeout);
}

export class Agent extends EventEmitter {
  /* read by scIsAgent: an instance of this port, or (below) of the https one */
  scAgentPort: any;
  onKeylogHandler: any;
  static defaultMaxSockets: number = Infinity;
  options: any;
  private _defaultPort: any;
  private _protocol: any;
  get defaultPort(): any { return this._defaultPort; }
  set defaultPort(v: any) { this._defaultPort = v; }
  get protocol(): any { return this._protocol; }
  set protocol(v: any) { this._protocol = v; }
  requests: any;
  sockets: any;
  freeSockets: any;
  keepAliveMsecs: any;
  keepAlive: any;
  maxSockets: any;
  maxFreeSockets: any;
  scheduling: any;
  maxTotalSockets: any;
  totalSocketCount: number;
  agentKeepAliveTimeoutBuffer: any;

  constructor(options?: any) {
    super();
    this.scAgentPort = true;
    this.onKeylogHandler = undefined;
    this.options = Object.assign({}, options);
    this.defaultPort = this.options.defaultPort || 80;
    this.protocol = this.options.protocol || "http:";
    if (this.options.noDelay === undefined) this.options.noDelay = true;
    this.options.path = null;
    this.requests = {};
    this.sockets = {};
    this.freeSockets = {};
    this.keepAliveMsecs = this.options.keepAliveMsecs || 1000;
    this.keepAlive = this.options.keepAlive || false;
    this.maxSockets = this.options.maxSockets || Agent.defaultMaxSockets;
    this.maxFreeSockets = this.options.maxFreeSockets || 256;
    this.scheduling = this.options.scheduling || "lifo";
    this.maxTotalSockets = this.options.maxTotalSockets;
    this.totalSocketCount = 0;
    const buffer: any = this.options.agentKeepAliveTimeoutBuffer;
    this.agentKeepAliveTimeoutBuffer =
      typeof buffer === "number" && buffer >= 0 && Number.isFinite(Number(buffer)) ? buffer : 1000;
    if (this.scheduling !== "fifo" && this.scheduling !== "lifo") {
      throw invalidValue("scheduling", this.scheduling, "'fifo', 'lifo'");
    }
    if (this.maxTotalSockets === undefined) {
      this.maxTotalSockets = Infinity;
    } else if (typeof this.maxTotalSockets !== "number") {
      const error = new TypeError('The "maxTotalSockets" argument must be of type number.');
      throw withCode(error, "ERR_INVALID_ARG_TYPE");
    } else if (!(this.maxTotalSockets >= 1)) {
      const error = new RangeError(`The value of "maxTotalSockets" is out of range. It must be >= 1. Received ${this.maxTotalSockets}`);
      throw withCode(error, "ERR_OUT_OF_RANGE");
    }
    this.on("newListener", (eventName: any) => {
      if (eventName === "keylog" && !this.onKeylogHandler) this.enableKeylog();
    });
    this.on("free", (socket: any, opts: any) => {
      const name: any = this.getName(opts);
      if (!socket.writable) {
        socket.destroy();
        return;
      }
      const requests: any = this.requests[name];
      if (requests?.length) {
        const next: any = requests.shift();
        setRequestSocket(this, next, socket);
        if (requests.length === 0) delete this.requests[name];
        return;
      }
      const req: any = socket._httpMessage;
      if (!req || !req.shouldKeepAlive || !this.keepAlive) {
        socket.destroy();
        return;
      }
      const freeSockets: any = this.freeSockets[name] || [];
      const freeLen: number = freeSockets.length;
      let count: number = freeLen;
      if (this.sockets[name]) count += this.sockets[name].length;
      if (this.totalSocketCount > this.maxTotalSockets || count > this.maxSockets ||
        freeLen >= this.maxFreeSockets || !this.keepSocketAlive(socket)) {
        socket.destroy();
        return;
      }
      this.freeSockets[name] = freeSockets;
      socket._httpMessage = null;
      this.removeSocket(socket, opts);
      socket.once("error", freeSocketErrorListener);
      freeSockets.push(socket);
    });
  }

  private enableKeylog(): void {
    this.onKeylogHandler = true;
    const lists: any[] = Object.values(this.sockets);
    for (let i = 0; i < lists.length; i++) {
      const list: any = lists[i];
      for (let j = 0; j < list.length; j++) attachKeylog(this, list[j]);
    }
  }

  createConnection(options: any, cb?: any): any {
    return net.createConnection(options, cb);
  }

  getName(options: any = {}): any {
    let name: string = String(options.host || "localhost");
    name += ":";
    if (options.port) name += options.port;
    name += ":";
    if (options.localAddress) name += options.localAddress;
    if (options.family === 4 || options.family === 6) name += `:${options.family}`;
    if (options.socketPath) name += `:${options.socketPath}`;
    return name;
  }

  addRequest(req: any, options: any, port?: any, localAddress?: any): void {
    if (typeof options === "string") {
      const legacy: any = {};
      legacy.host = options;
      legacy.port = port;
      legacy.localAddress = localAddress;
      options = legacy;
    }
    options = Object.assign({}, options, this.options);
    if (options.socketPath) options.path = options.socketPath;
    normalizeServerName(options, req);
    const name: any = this.getName(options);
    this.sockets[name] ||= [];
    const freeSockets: any = this.freeSockets[name];
    let socket: any;
    if (freeSockets) {
      while (freeSockets.length && freeSockets[0].destroyed) freeSockets.shift();
      socket = this.scheduling === "fifo" ? freeSockets.shift() : freeSockets.pop();
      if (!freeSockets.length) delete this.freeSockets[name];
    }
    const freeLen: number = freeSockets ? freeSockets.length : 0;
    const sockLen: number = freeLen + this.sockets[name].length;
    if (socket) {
      this.reuseSocket(socket, req);
      setRequestSocket(this, req, socket);
      this.sockets[name].push(socket);
    } else if (sockLen < this.maxSockets && this.totalSocketCount < this.maxTotalSockets) {
      this.createSocket(req, options, (err: any, s: any) => {
        if (err) {
          handleSocketAfterProxy(err, req);
          req.onSocket(s, err);
          return;
        }
        setRequestSocket(this, req, s);
      });
    } else {
      this.requests[name] ||= [];
      req.scRequestOptions = options;
      this.requests[name].push(req);
    }
  }

  createSocket(req: any, options: any, cb: any): void {
    options = Object.assign({}, options, this.options);
    if (options.socketPath) options.path = options.socketPath;
    normalizeServerName(options, req);
    const timeout: any = req.timeout || this.options.timeout || undefined;
    if (timeout) options.timeout = timeout;
    const name: any = this.getName(options);
    options._agentKey = name;
    options.encoding = null;
    let called = false;
    const oncreate = (err: any, s?: any): void => {
      if (called) return;
      called = true;
      if (err) {
        cb(err);
        return;
      }
      this.sockets[name] ||= [];
      this.sockets[name].push(s);
      this.totalSocketCount++;
      installListeners(this, s, options);
      cb(null, s);
    };
    if (this.keepAlive) {
      options.keepAlive = this.keepAlive;
      options.keepAliveInitialDelay = this.keepAliveMsecs;
    }
    const newSocket: any = this.createConnection(options, oncreate);
    if (newSocket) oncreate(null, newSocket);
  }

  removeSocket(s: any, options: any): void {
    const name: any = this.getName(options);
    const sets: any[] = [this.sockets];
    if (!s.writable) sets.push(this.freeSockets);
    for (let sk = 0; sk < sets.length; sk++) {
      const sockets: any = sets[sk];
      if (sockets[name]) {
        const index: number = sockets[name].indexOf(s);
        if (index !== -1) {
          sockets[name].splice(index, 1);
          if (sockets[name].length === 0) delete sockets[name];
        }
      }
    }
    let req: any;
    if (this.requests[name]?.length) {
      req = this.requests[name][0];
    } else {
      const keys = Object.keys(this.requests);
      for (let i = 0; i < keys.length; i++) {
        const prop: any = keys[i];
        if (this.sockets[prop]?.length) break;
        req = this.requests[prop][0];
        options = req.scRequestOptions;
        break;
      }
    }
    if (req && options) {
      req.scRequestOptions = undefined;
      this.createSocket(req, options, (err: any, socket: any) => {
        if (err) {
          handleSocketAfterProxy(err, req);
          req.onSocket(null, err);
          return;
        }
        socket.emit("free");
      });
    }
  }

  keepSocketAlive(socket: any): boolean {
    socket.setKeepAlive(true, this.keepAliveMsecs);
    socket.unref();
    let agentTimeout: any = this.options.timeout || 0;
    let canKeepSocketAlive = true;
    const response: any = socket._httpMessage?.res;
    if (response) {
      const keepAliveHint: any = response.headers["keep-alive"];
      if (keepAliveHint) {
        const hint: any = /^timeout=(\d+)/.exec(String(keepAliveHint))?.[1];
        if (hint) {
          let serverHintTimeout: number = Number.parseInt(String(hint), 10) * 1000 - Number(this.agentKeepAliveTimeoutBuffer);
          serverHintTimeout = serverHintTimeout > 0 ? serverHintTimeout : 0;
          if (serverHintTimeout === 0) canKeepSocketAlive = false;
          else if (serverHintTimeout < agentTimeout) agentTimeout = serverHintTimeout;
        }
      }
    }
    if (socket.timeout !== agentTimeout) socket.setTimeout(agentTimeout);
    return canKeepSocketAlive;
  }

  reuseSocket(socket: any, req: any): void {
    socket.removeListener("error", freeSocketErrorListener);
    req.reusedSocket = true;
    socket.ref();
  }

  destroy(): void {
    const sets: any[] = [this.freeSockets, this.sockets];
    for (let s = 0; s < sets.length; s++) {
      const set: any = sets[s];
      const keys = Object.keys(set);
      for (let v = 0; v < keys.length; v++) {
        const list: any = set[keys[v]];
        for (let n = 0; n < list.length; n++) list[n].destroy();
      }
    }
  }
}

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
    let name: string = String(super.getName(options));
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

/* `v instanceof http.Agent` / `https.Agent` when a class extends one of them: the runtime's own agent, or a subclass instance. */
export function scIsAgent(v: any): boolean {
  return v instanceof http.Agent || (typeof v === "object" && v !== null && v.scAgentPort === true);
}

export function scIsHttpsAgent(v: any): boolean {
  return v instanceof https.Agent || (typeof v === "object" && v !== null && v.scSecureAgentPort === true);
}
