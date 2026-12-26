// http.request / http.get whose arguments only their values tell apart (URL or options, options or callback), and the client of
// `(secure ? https : http)`: Node reads them by value. An untyped options object used to be taken for the response callback.
import * as http from "node:http";
import * as https from "node:https";

const one = (url) => http.request(url);
const two = (url, opts) => http.request(url, opts);
const three = (url, opts, cb) => http.request(url, opts, cb);
const got = (a, b, c) => http.get(a, b, c);
const either = (secure, url, opts) => (secure ? https : http).request(url, opts);

const server = http.createServer((q, r) => r.end(q.method + " " + q.url + " " + (q.headers["x-tag"] ?? "-")));

/** @returns {Promise<void>} */
function answer(label, req, end) {
  return new Promise(/** @param {() => void} done */ (done) => {
    req.on("response", (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => {
        console.log(label, res.statusCode, body);
        done();
      });
    });
    if (end) req.end();
  });
}

/** @returns {Promise<void>} */
function said(label, make) {
  return new Promise(/** @param {() => void} done */ (done) => {
    make((res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => {
        console.log(label, res.statusCode, body);
        done();
      });
    });
  });
}

async function main(port) {
  const base = "http://127.0.0.1:" + port;
  await answer("url", one(base + "/a"), true);
  await answer("url object", http.request(new URL(base + "/a2?x=1")), true);
  await answer("options", one({ host: "127.0.0.1", port, path: "/b", method: "PUT" }), true);
  await answer("url+options", two(base + "/c", { method: "POST", headers: { "x-tag": "t" } }), true);
  await answer("url+empty", two(base + "/d", {}), true);
  await answer("url+undefined", two(base + "/e", undefined), true);
  await said("url+cb", (cb) => {
    two(base + "/f", cb).end();
  });
  await said("options+cb", (cb) => {
    two({ port, host: "127.0.0.1", path: "/g" }, cb).end();
  });
  await said("url+options+cb", (cb) => {
    three(base + "/h", { method: "DELETE" }, cb).end();
  });
  await said("get url+cb", (cb) => {
    got(base + "/i", cb);
  });
  await said("get url+options+cb", (cb) => {
    got(base + "/j", { headers: { "x-tag": "g" } }, cb);
  });
  await answer("either", either(false, base + "/k", { method: "PATCH" }), true);
  try {
    either(true, base + "/l", {});
  } catch (e) {
    console.log("mismatch", e.code, e.message);
  }
  server.close();
}

server.listen(0, () => main(server.address().port));
