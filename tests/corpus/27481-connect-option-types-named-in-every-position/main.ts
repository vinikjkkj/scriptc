// Node's connect-option types named as annotation, parameter, return type, generic argument, array element and optional member.
import * as tls from "node:tls";

interface Holder { opts?: tls.ConnectionOptions; list: tls.ConnectionOptions[] }
type Box<T> = { v: T };

function param(o: tls.ConnectionOptions): string { return `${o.host ?? "?"} ${o.port ?? 0}`; }
function ret(): tls.ConnectionOptions { return { host: "r", port: 2 }; }
function inter(o: Partial<tls.ConnectionOptions> & { rejectUnauthorized?: boolean }): string { return String(o.host); }

const annotated: tls.ConnectionOptions = { host: "a", port: 1, rejectUnauthorized: false };
const box: Box<tls.ConnectionOptions> = { v: { host: "g", port: 3 } };
const list: Array<tls.ConnectionOptions> = [{ host: "l", port: 4 }];
const h: Holder = { opts: { host: "o", port: 5 }, list: [{ port: 6 }] };
const spread: tls.ConnectionOptions = { ...annotated, servername: "s" };
console.log(param(annotated), param(ret()), param(box.v), list[0]!.port, h.opts?.host, h.list[0]!.port);
console.log(inter({ host: "i" }), Object.keys(spread).join(), param(spread));
const made = new Map<string, tls.ConnectionOptions>([["k", { port: 7 }]]);
console.log(made.get("k")?.port, Object.keys(h.opts ?? {}).join());
