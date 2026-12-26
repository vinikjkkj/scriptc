// https requests with no `agent` reuse the connection (no second handshake) under Node's name for it: a request that
// verifies against a CA does not take an unverified one. The server's Connection: close and Keep-Alive hint are kept
// to, five idle seconds close it, and a request made inside 'end' cannot have the socket yet.
import http from "node:http";
import https from "node:https";

const cert = `-----BEGIN CERTIFICATE-----
MIIDMTCCAhmgAwIBAgIUW8gnmOrZX1UUz91RllR70Yf6jSkwDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTIyNjE4NDk0OFoXDTM1MDMx
NDE4NDk0OFowFDESMBAGA1UEAwwJbG9jYWxob3N0MIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEAtYyCycvHY1vkzAo3Ai4JXj/Ea1yTz+jeo0S5wMBkaprS
eiFqDFQxm63fxoSOE8Uz25hko8bP1+vEr2DaJ/vjkKMfb46V2SnegfO/YbgMtApq
vFs8nAhmCTghRu8G6xh/oiZ4p6Pqqi+snqtmADysxQItv9t8G6vC0km9HbNYInwH
bj1sjITXe3LFT0Y1DNJ/kuJykj0ErGgV7w6or9OFTmFTo1wK6feBmcC7rY4Jgi9e
59ZFf2IWVob86tj8rNb2LJV2J2SS2wyKyAOYk/UBz9KXcsUsVVUZ4Zcy6NHKJDga
h4cq6wKeDjOboTt9LowB49duw1g2hjQBndUKgM2HQQIDAQABo3sweTAdBgNVHQ4E
FgQUDnfFIEZMLZPFteDEj0ShY31/YA4wHwYDVR0jBBgwFoAUDnfFIEZMLZPFteDE
j0ShY31/YA4wDwYDVR0TAQH/BAUwAwEB/zAmBgNVHREEHzAdgglsb2NhbGhvc3SC
Cm90aGVyLnRlc3SHBH8AAAEwDQYJKoZIhvcNAQELBQADggEBAAkuIRQNK46+eSfv
jejERkfv4bByE6IFtdaq9GL6vyaLa+7lDjwPT4ZnKP40CA5pj+Ta5OgFLDmM88ja
YoU2H81VhWA5H1SPZyXurrvTM4yDJZsMVD8hb1cDMLavDcmfkINn442quT4T+Vm4
fYm0DUVw1GkoSd561c1vpg52UJFjoSkLxRmdyZg8LEmb2AHek+7lZk3jIlAO/vjO
ZPMB6TLk1Ip+iXR7UvjifYrqJjtJHlmV1rUK1gLNezIDAoBb1k+++F0fNr4hrYcr
/+M50ngUWueDyzRMCiYbynSGc0RkRLU9dncIn+XqiHG/ACx6nUrd4bDkmVXCFKMT
UoMGyLc=
-----END CERTIFICATE-----
`;
const key = `-----BEGIN PRIVATE KEY-----
MIIEugIBADANBgkqhkiG9w0BAQEFAASCBKQwggSgAgEAAoIBAQC1jILJy8djW+TM
CjcCLgleP8RrXJPP6N6jRLnAwGRqmtJ6IWoMVDGbrd/GhI4TxTPbmGSjxs/X68Sv
YNon++OQox9vjpXZKd6B879huAy0Cmq8WzycCGYJOCFG7wbrGH+iJnino+qqL6ye
q2YAPKzFAi2/23wbq8LSSb0ds1gifAduPWyMhNd7csVPRjUM0n+S4nKSPQSsaBXv
Dqiv04VOYVOjXArp94GZwLutjgmCL17n1kV/YhZWhvzq2Pys1vYslXYnZJLbDIrI
A5iT9QHP0pdyxSxVVRnhlzLo0cokOBqHhyrrAp4OM5uhO30ujAHj127DWDaGNAGd
1QqAzYdBAgMBAAECgf8dT+fOAm4u8fypn6dCCCzQYCYBL5wDSutSG8aMrdjeCCFI
7BwzNrohE0cOG64qLazccmkisvbb5d/bxnIdV+NmIZrxvWke/E5GAmo5XNNa6P5S
wGheHlJbKrTfabhe55Wz7deNOZSp5bNOlbM3q+mOkCDS2UfbL+BEvk3KfdUSZq53
AAoBR/dYuju2Gy3rIJyYxqC6drfzcTNVkel4HipvmpwMuEMqQtSGf5GCPWKnXzWS
5/lN8HLKXDFwkH2cIkVuWWNEnkXxS13/SqjxJaZtVjwtMShh6wP0xs1Bw50UvDVZ
SXkJNS8F6g1Mjf1uttk7HZVhnpdaYUkNM+5zp8ECgYEA4AfwDNodFQLcIgZtP+W8
7lRyTURW2qE6ksaQ5B7qF6qDRfbYXv8RvzN+LN6kw0R/FKjGpRCqgPRs5rPmStr8
VWweVTPB/RZJqah6UzW4TB3j0lQFOptX/NEqfjhV736rO07xtne65E1VHKxyf5fG
9yqc0TFh1P/jL49WUXzLqYUCgYEAz3SpOHBsESn4NTY6qq1xQF8iXg1U8cw/J6O4
HRj8NIhj9wuBvSWXVk2ECqKuDyh7de/lAjmT8/XeUULFtN6AhosTFu94AcdwceXH
Q+vR0RtNxAFEEUPXjVPG+qz6l3oZh/3GCzljRLXwnJpRhe0/LBhrP6dqKfPpxQ+Z
qqN4VY0CgYBGBpUlH0Q53hP62rFpaKEeiezUdAkF+6F4YXLGq1cWoKi5xMerIeVl
M248DjfIBXAHgB3fWI9DEaO8lPzl5v86oDn2/d+kAURzMINT4RXDTRB6HOMph4cA
Mk0q+Ob7nkddmXZ6R4B2fimdddWwRjvd5EbyKJJg5r8XjaE4hV6PlQKBgB16FhFO
6AwISpxE+FEIE+9xlRCIFGnG+7JGMQLxaeSM/Kc9m1Gk5bv9h6V7OAAvYFuBmqiW
Rc+EP/KL6kuo0dpMKIo5vHOEQxXr8ERWXZm4p3QSOfm6CgaqwLsdmP2s+7O2+0zc
+p3ovCeERdEhxLgfQB3rS8pqPe0iKlN0psSBAoGAGLdGJ/15wJLn3Tqj/9f5xj0L
4Nc71grXrgbNFSe2AlDpB2la2AH0VKNGcBYXtyuymUuwfT1Z+E7lOo+6zp9pOMoI
4qRnJNIniR5MJUlsrjkj1Tq5lQmm8PhvyOrs5crzzxVKFtCojpvZD2/nhUklCBYl
2VAZC961M9Ee51kFyVg=
-----END PRIVATE KEY-----
`;

let connections = 0;
const serve = (req: http.IncomingMessage, res: http.ServerResponse): void => {
  if (req.url === "/close") res.setHeader("Connection", "close");
  if (req.url === "/short") res.setHeader("Keep-Alive", "timeout=1");
  res.end(String(req.headers.connection));
};
const server = https.createServer({ cert, key }, serve);
server.on("secureConnection", () => connections++);
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const get = (label: string, options: https.RequestOptions): Promise<void> =>
    new Promise((done) => {
      const req = https.get({ host: "127.0.0.1", port, path: options.path, rejectUnauthorized: false }, (res) => {
        let body = "";
        res.on("data", (d: Buffer) => (body += String(d)));
        res.on("end", () => {
          console.log(label, body, connections, req.reusedSocket);
          done();
        });
      });
    });
  const verified = (label: string): Promise<void> =>
    new Promise((done) => {
      const req = https.get({ host: "localhost", port, path: "/", ca: cert }, (res) => {
        res.resume();
        res.on("end", () => {
          console.log(label, connections, req.reusedSocket);
          done();
        });
      });
    });
  const inside = (): Promise<void> =>
    new Promise((done) => {
      https.get({ host: "127.0.0.1", port, path: "/a", rejectUnauthorized: false }, (res) => {
        res.resume();
        res.on("end", () => {
          const second = https.get({ host: "127.0.0.1", port, path: "/b", rejectUnauthorized: false }, (r) => {
            r.resume();
            r.on("end", () => {
              console.log("asked inside end", connections, second.reusedSocket);
              done();
            });
          });
        });
      });
    });
  const quiet = (): Promise<void> =>
    new Promise((done) => {
      https.get({ host: "127.0.0.1", port, path: "/", rejectUnauthorized: false }, (res) => {
        res.resume();
        res.on("end", () => done());
      });
    });
  const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
  const run = async (): Promise<void> => {
    for (let i = 0; i < 3; i++) await get("plain", { path: "/" });
    await get("server-closes", { path: "/close" });
    await get("after-close", { path: "/" });
    await get("short-hint", { path: "/short" });
    await get("after-short", { path: "/" });
    await verified("ca-first");
    await verified("ca-second");
    await get("unverified-again", { path: "/" });
    await inside();
    await wait(5600);
    await get("after-idle", { path: "/" });
    await Promise.all([quiet(), quiet(), quiet()]);
    await get("after-par", { path: "/" });
    console.log("done", connections);
    server.close();
  };
  void run();
});
