// Runs code from many places (JSON, regex, dates, sort, hashes, ciphers, zlib, events, format, URL) before its first idle, so the program's
// executable text is several 64 KiB fault-around windows and the drop has much to return.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { format, inspect } from "node:util";
import { deflateSync, gunzipSync, gzipSync, inflateSync } from "node:zlib";

console.log(JSON.stringify(JSON.parse('{"a":[1,2,3],"b":{"c":"d","e":1.5e300}}'), null, 2));
console.log("ab-123".replace(/(\d+)/, "<$1>"), "a1b2c3".split(/\d/).join("."), /(\d{4})-(\d\d)/.exec("2026-12-29")![1]);
console.log(new Date(0).toISOString(), new Date("2026-12-29T10:00:00Z").getTime(), new Date(86400000).getUTCDay());
console.log([3, 1, 2].sort((a, b) => a - b).join(","), [1, 2, 3, 4].filter((x) => x % 2 === 0).reduce((a, b) => a + b, 0));
console.log(createHash("sha256").update("hello").digest("hex"), createHash("sha1").update("x").digest("base64"), createHash("md5").update("x").digest("hex"));
console.log(createHmac("sha256", "k").update("m").digest("hex").slice(0, 16), randomBytes(16).length);
const key = Buffer.alloc(32, 7);
const iv = Buffer.alloc(16, 9);
const enc = createCipheriv("aes-256-cbc", key, iv);
const ct = Buffer.concat([enc.update(Buffer.from("secret message")), enc.final()]);
const dec = createDecipheriv("aes-256-cbc", key, iv);
console.log(Buffer.concat([dec.update(ct), dec.final()]).toString("utf8"));
console.log(inflateSync(deflateSync(Buffer.from("abc".repeat(100)))).length, gunzipSync(gzipSync(Buffer.from("zz"))).toString());
const em = new EventEmitter();
em.on("x", (v: number) => console.log("got", v));
em.emit("x", 5);
const m = new Map<string, number>([["a", 1]]);
console.log(m.get("a"), new Set([1, 2, 2]).size, (2n ** 100n).toString(), (1234567.891).toFixed(2), (255).toString(16));
console.log(format("%s %d %j", "a", 1, { b: 2 }), inspect({ deep: [{ n: 1 }] }));
console.log(Buffer.from("hello", "utf8").toString("base64"), "Stra\u00dfe".toUpperCase(), encodeURIComponent("a b&c"), new URL("http://u@h:1/p?q=1#f").search);
let n = 0;
const t = setInterval(() => {
  n++;
  if (n === 3) {
    clearInterval(t);
    console.log("wide", n);
  }
}, 50);
