// LAB ONLY: links every vendored library a bench program can link, so that no timed build pays for compiling one.
import { connect } from "node:tls";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
console.log(/a+(b)?/.test("aa"), gzipSync("x").length, typeof connect, createHash("sha256").update("x").digest("hex").length);
