// The `ciphers` of a run-time tls.connect record and of createSecureContext restrict what the handshake offers: the
// one suite named is the one negotiated, TLS 1.3 suites are a list of their own, and a list that names nothing is
// Node's error.
import * as tls from "node:tls";

const key = `-----BEGIN PRIVATE KEY-----
MIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQC93h5XGFeV6iLd
auKuWEE3sV8YgHWjhpAizausQS9A9FPzq/Clf4bFaLLXklpfLkm955Ijet7y26GR
BCe+7CYymKBjolc7Mum3E6OISQTEIZcXTXE4dbLcoZZvqZNDy/l5oSSgoqlDGZuc
Rj+148N4D+eg9pd482cZQeh7TMIcVBYfn1ywIJghN4OSTXVP9C1vDtN+/8Acf2Q0
byTJHiWgqW2h/ZvERAENdtVpl5eMn7nIdT6sicOPdLieVY/Zykg0tBLN19WRCG5C
MncnZCFzFtUQz4sYdKlxu9zA6pq02g8VUn5F38hHJv1af41fIxXIY1GBnMtL/6Tg
Cg58jyWXAgMBAAECggEAD22VGY6oz0254jQP52Ap1yoFMtXSuU7zN2DEVQ2W7A2Z
JMZmmjbFRL/qiF8kE3KMxhmjDlmq9CD/UpamhCURlYWWwtcrhMFGVydetRxPKYDG
k5DUumRrUZzvvx27Ea8+vltnFoZ2f9/80l4C9KIP/W7iwM7zeqiMoB4dk1H8E+u9
ZD+dkwk3ilAyC0nkpC8srUpdvkNsC1oaA+cdb8jIDLpqwmbUICz+Y7d1HaGvcOyg
FK93Xy6kXQJ7EcsUQAvwJEcjHDTq77kw7x89evxyNRnq/57Z/D/j8w2rkZ2fn7jh
wSLLcg+wywrshxRyo8B3wqmb/3gmUlO5hT6XjPuMwQKBgQDlxlb0LUbwMRMkMjcB
0oQCps3jEZKEEb4nXn+rNDf8gN8tg1V19qkFIFNFoprEq8itwQcR0py0fpM+8MWS
eREIGwB6YipmLfaRCHpANBwP2s2Cftp3nN2n2ZDhZqjWjrHhCAcwYwO/m/tI5zUe
ZthZ99j0bIcllozvIupSYN5iywKBgQDTicFVihZLmRy6WkIKNVa+X5EKrTXfavz5
Pv+w4qtUD2QbGM/Ucutt+7pnaJFIbvAf1fhMtTr1H62ui0vB3+GfNWz9qPO5xZRV
Efi7AnGcGKo7Kkn9in+Jl9VqZsMuSqrdcz6mO81pMbjdgPXfQbmUTyDs/Y3eoqI2
ZbEApbuS5QKBgBUaUTQd0G0Q5MQnRHwLXIptzWz0WTN9+avd9vW/VwD+yQCCFmA+
JinNXTiBBZvYdxbWKpMNd8zv7xARxuN78P+Ak1uqFmDKCeIqGCg7YPRn0QYSJnhj
1MuspKy+4/TIqDeVqCtefKKlbb+1VGCVa3tf0vIn4YWnPQxddY3ZTbNfAoGAJywT
SSvRBR7NWxTrtcg6z/YSfc+lckH1ppIr9y2CXIadGwd1NPoy7qL22b9bZ/ZjMQIG
gO3uhQXgu7m/xZ8XwMu76x0mRPh5h2dUkAzbzPQkUeB64yCKjYg4VQPCkQfyrB9z
MoVQfHJgsWP4I+ef3f7pMfmiE+A5+ajLJjuKiKECgYA83QVa6GDoEb8RTTytS97t
Lvx/m3DNS5/eesWI91I79wy9kDWNOjplQNfvEolKE75j34OLORU4ZO0H7gxhgp+V
xww+QAuME3oJsy8YOINoByM8CHloddN2UAsNR8oaegSOBtWK0wBpStHXXy0Vl2Ow
QZsuWzo1pIdsSgUVDJACGA==
-----END PRIVATE KEY-----
`;
const cert = `-----BEGIN CERTIFICATE-----
MIIDDjCCAfagAwIBAgIUNGfrRZk4Aoy64Q9gKxueyjDWWD8wDQYJKoZIhvcNAQEL
BQAwETEPMA0GA1UEAwwGdGVzdGNhMB4XDTI2MTIyNjEzMjQ0M1oXDTI3MDEyNTEz
MjQ0M1owETEPMA0GA1UEAwwGc2VydmVyMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A
MIIBCgKCAQEAvd4eVxhXleoi3WrirlhBN7FfGIB1o4aQIs2rrEEvQPRT86vwpX+G
xWiy15JaXy5JveeSI3re8tuhkQQnvuwmMpigY6JXOzLptxOjiEkExCGXF01xOHWy
3KGWb6mTQ8v5eaEkoKKpQxmbnEY/tePDeA/noPaXePNnGUHoe0zCHFQWH59csCCY
ITeDkk11T/Qtbw7Tfv/AHH9kNG8kyR4loKltof2bxEQBDXbVaZeXjJ+5yHU+rInD
j3S4nlWP2cpINLQSzdfVkQhuQjJ3J2QhcxbVEM+LGHSpcbvcwOqatNoPFVJ+Rd/I
Ryb9Wn+NXyMVyGNRgZzLS/+k4AoOfI8llwIDAQABo14wXDAaBgNVHREEEzARhwR/
AAABgglsb2NhbGhvc3QwHQYDVR0OBBYEFPhXS99Op5lwI5THd3gHcMFWVuvRMB8G
A1UdIwQYMBaAFPPwTrePbR+Vm8DvefSR3rZHiYy1MA0GCSqGSIb3DQEBCwUAA4IB
AQDdYJ2rDjB/TGid3+7gZ+MEFRoHl+zmkWblzJRVn4ypIRMalJ2hXbj42v4xc9wN
fn4yS2YrG8w3swE8MkllGHrpasDPgwurMGkWQYvN5a9VsvZtWYNNLpUT2h9cxf6h
/0VUtfkWJ4M5t0EboXlQTsvVPpQC2zWLZ1rmUPQknUTL7u8JRp7Lc83DQ/OLTqSh
YMkksoWh7djN63uoQuetr6PyCQ10CD/Gsc2U01wnKUiFYwZnIVORBsIusRNSnBfO
/6wPbQ97VOTTfSFf4f64sjd/dinuexr3ZZ8Q1LIvlW+jLbxMCmG0wtyd8CXlXW0N
KrmuZu+jdw/1ocyMJ8lmn31Q
-----END CERTIFICATE-----
`;

const box = (v: unknown): any => v;

const server = tls.createServer({ key, cert }, (c) => {
  c.on("error", () => {});
  c.end("hello");
});

function run(label: string, port: number, extra: Record<string, unknown>): Promise<void> {
  return new Promise<void>((done) => {
    const options: any = box({ host: "127.0.0.1", port, rejectUnauthorized: false });
    for (const k of Object.keys(extra)) options[k] = extra[k];
    let got = "";
    let failed = false;
    try {
      const s = tls.connect(options, () => console.log(label, JSON.stringify(box(s).getCipher()), box(s).getProtocol()));
      s.on("data", (d: Buffer) => { got += String(d); });
      s.on("error", () => { failed = true; });
      s.on("close", () => {
        console.log(label, "close", got, failed);
        done();
      });
    } catch (e) {
      console.log(label, "throw", (e as NodeJS.ErrnoException).code);
      done();
    }
  });
}

server.listen(0, "127.0.0.1", async () => {
  const port = (server.address() as { port: number }).port;
  await run("gcm 256", port, { ciphers: "ECDHE-RSA-AES256-GCM-SHA384", maxVersion: "TLSv1.2" });
  await run("chacha", port, { ciphers: "ECDHE-RSA-CHACHA20-POLY1305", maxVersion: "TLSv1.2" });
  await run("through a context", port, { secureContext: tls.createSecureContext(box({ ciphers: "ECDHE-RSA-AES128-GCM-SHA256", maxVersion: "TLSv1.2" })) });
  await run("tls 1.3 suite", port, { ciphers: "TLS_CHACHA20_POLY1305_SHA256" });
  await run("unknown name", port, { ciphers: "NOT-A-CIPHER" });
  await run("empty result", port, { ciphers: "HIGH:!HIGH" });
  await run("only separators", port, { ciphers: "::" });
  server.close();
});
