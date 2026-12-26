// The members of a tls.connect record that say what to offer and how to dial: ALPNProtocols, lookup, family,
// autoSelectFamily, hints and localAddress from a record known at run time, and the same dial members ignored when a
// `socket` is given, as an agent that spreads its request options does.
import * as net from "node:net";
import * as tls from "node:tls";
import * as http2 from "node:http2";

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

function run(label: string, options: any): Promise<void> {
  return new Promise<void>((done) => {
    let got = "";
    let code = "";
    try {
      const s = tls.connect(options, () => console.log(label, "secure"));
      s.on("data", (d: Buffer) => { got += String(d); });
      s.on("error", (e) => { code = String((e as NodeJS.ErrnoException).code); });
      s.on("close", () => {
        console.log(label, "close", got, code);
        done();
      });
    } catch (e) {
      console.log(label, "throw", (e as NodeJS.ErrnoException).code);
      done();
    }
  });
}

const server = tls.createServer({ key, cert }, (c) => {
  c.on("error", () => {});
  c.end("hello");
});

server.listen(0, "127.0.0.1", async () => {
  const port = (server.address() as { port: number }).port;
  const record = (extra: Record<string, unknown>): any => {
    const o: any = box({ host: "localhost", port, rejectUnauthorized: false });
    for (const k of Object.keys(extra)) o[k] = extra[k];
    return o;
  };
  const resolver = (host: string, options: unknown, callback: any): void => {
    console.log("lookup", host, JSON.stringify(options));
    callback(null, [{ address: "127.0.0.1", family: 4 }]);
  };
  await run("alpn", record({ ALPNProtocols: ["http/1.1"] }));
  await run("alpn wire", record({ ALPNProtocols: Buffer.from("\x08http/1.1") }));
  await run("lookup", record({ lookup: box(resolver) }));
  await run("family", record({ family: 4 }));
  await run("every address", record({ autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 500 }));
  await run("local address", record({ host: "127.0.0.1", localAddress: "127.0.0.1" }));
  const under = net.connect(port, "127.0.0.1");
  await new Promise<void>((ready) => under.once("connect", () => ready()));
  await run("over a socket", box({ socket: under, rejectUnauthorized: false, lookup: box(resolver), family: 4, localPort: 1, autoSelectFamily: true, ALPNProtocols: ["http/1.1"] }));
  server.close();

  const h2 = http2.createSecureServer({ key, cert });
  h2.on("session", (session) => session.on("error", () => {}));
  h2.listen(0, () => {
    const h2port = (h2.address() as { port: number }).port;
    const s = tls.connect(box({ host: "127.0.0.1", port: h2port, rejectUnauthorized: false, ALPNProtocols: ["h2"] }), () => {
      console.log("h2 secure");
      s.once("data", () => {
        console.log("h2 server speaks first");
        s.destroy();
        // a server that shares no protocol with the client says so in an alert, whose code the error carries
        const refused = tls.connect(box({ host: "127.0.0.1", port: h2port, rejectUnauthorized: false, ALPNProtocols: ["foo"] }));
        refused.on("error", (e) => console.log("no shared protocol", (e as NodeJS.ErrnoException).code));
        refused.on("close", () => h2.close());
      });
    });
    s.on("error", () => console.log("h2 error"));
  });
});
