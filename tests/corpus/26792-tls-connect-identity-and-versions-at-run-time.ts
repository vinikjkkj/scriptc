// cert, key, passphrase, minVersion and maxVersion of a tls.connect record known only at run time reach the handshake:
// an encrypted key with its passphrase and with a wrong one, a version cap, a floor the server is below, and a version
// name Node refuses.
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
const lockedKey = `-----BEGIN ENCRYPTED PRIVATE KEY-----
MIIFNTBfBgkqhkiG9w0BBQ0wUjAxBgkqhkiG9w0BBQwwJAQQqQUZOSjpD9leyHWL
xU9/JAICCAAwDAYIKoZIhvcNAgkFADAdBglghkgBZQMEASoEEORzSolFEqePgonn
xqlCD00EggTQ3IofL/bZGuAdAdhq6tLCFOcCMgKWImNWEjhudKSWQNU1kQbXingq
9tuAbkPIXfEZWeCLbZUAaQU3Gje2jmwoS/TvCunEq1r+CSBQ4X3qreuBQHHEVCzl
f1JeCNlpkVvbwkoQ8RMbyAFDl5PElxtxtU9TxQXYsG9rJvbmn+oR3CJUb6Czx+nr
GT3So4W8wvpo8JHqnuU17dTbnGu6esTso+Vpm6SKcmrw9KiJ5LnDVdApR8JcuMzc
cgWAMAN7bxusQj/ij7WHst1nlMb9tXqwDID3g6usuwr6t6QgoMzwRTFwdNzqAuER
uIbZw+ROFFNLmosmJDF/9f7FwajhXzeRXuEERojlKAKib0jjsoO/V0qfThH7oikw
/i7t96cYww15yUDgeTEAgyDtAv+Cg6M1pCTvOSpWF971eYSnHcsGY+3FaebSIpxK
2cA1znDapBhEnidk3xhtBWWP537mOhotW+5WRVGykoP9AV7W83xD49mCdrjhh7aZ
zbZ17zMT0t7M3uiNW55DfvIcOc4UkTVUgVHJbJ3nfjuMSlZTeIkX3CnyP1UV9F7G
EtF+NxR9sr7QX7f6fQLCy/r4IGrJ421FJwp7UR3/v++sVlHU7v9mSUnRnQ7Evkcg
ApOyYut4KN0xx7KlbZHEAfSZ4bsbEEp+CNA6ihsPbyfqlxu53Ze+T0i5aFtCq8Io
WgvCbjqwJ7JlmH3nYfYgeyE5YcAXuSR6Ayjl3d8xeA7xOKhu9N5JGuhX0uYZOJgE
0tgud1mqAsDRuCyXSpxwjT+JoK1gHxwN/qBbVzMxuGGfvhaxiuzXljNKbEQ3i/Ik
d69v6NDcPllM4gPrPK8FbwMzxP5GobDzItLN4qltdbj337ggNNgtAfPQKRCALucH
xbLaTaStXdGu+0gR4XniFDJi5RtHnT7nsjT9gVuPmMo+QnqsF1C2oKLnRalfqOi3
ICbtEB76og3CpAp6sHteu4nV7JKYkRdeV2OZ0NTY0itRWuJIW6lpVVhjTnhDjzUc
TtcrTpF1N3t/XotKZgqE87HrhTQvCY74YacXIWN90bQvIcsdvsMR8JkNUvLT0ETE
0qEw4PfhfoC+VtHfkOJxuGpChQh+gEPmrTm1fZU1SLpGoPqFOoTRHVZWBYWzmpA+
VASBDp3zm6e5iml6SjLFpkVZhfag3mKvUNJDPEWP2tZmDkeIo+pjvogRA5SXfJho
2om1V5Z+etgFroyvbhqp2OaqqwQIFuWo8MkCEpmbrdiAAeS7Dep+yFsUQiF1BcyW
YnRpox2t6OBDD0bK5kvD5x0dzcM9RP6jAJG8TEcYN9adrLse8mWh8EaCTiekIhPs
qEwev9/tysefPhSVpJDiAJd+PnrAeCguWnn1q8hPZkQILlxU9SiSonACbYaU54h9
KZjzuZcFH3mhb88r4KjFtgSulAkmx39DLPKpG+nXj24YR24jKj5WMhsznhZ1+OGY
4QAP3XxXPxXvf6wG0vfJPQalzNXFNEkrAqzaME1UZjGvlDNo9qvHbMJRQczB1/xz
ob9QUlHhA+MYe93x5Gb4IiQBwWRbjNpvzL12cN+bNOtCKnvUe29SHCGhfeVk6Fqg
qGa2cSO44CBiCuOSqqmlP0vhs7N+CV3YPEdxaeS1A8mnMsRCOQiIzD8=
-----END ENCRYPTED PRIVATE KEY-----
`;
const ownCert = `-----BEGIN CERTIFICATE-----
MIIDDjCCAfagAwIBAgIUNGfrRZk4Aoy64Q9gKxueyjDWWEAwDQYJKoZIhvcNAQEL
BQAwETEPMA0GA1UEAwwGdGVzdGNhMB4XDTI2MTIyNjEzMjQ0M1oXDTI3MDEyNTEz
MjQ0M1owETEPMA0GA1UEAwwGY2xpZW50MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A
MIIBCgKCAQEAuR9m2PIXHc83r7LWfcRRHjUJQAvgVJgVlY+5bZkgKP9j16JKa4cH
bX9USy3te6EFV6FSBAWscxZRwlsAHEDzBw7a2gHQFtaAqPu2nyoUEpayeu9z1++C
rvYa7aw/PXspjEVvbJ7SO7R3HoEHO0fVCz8D3o5zkOL5JxTs7F/eBTndNHghoCJ2
HDf5NTuC4+9qopnjQT7Gedh76iI/AK0CfKU9Ba1gU/fYolxHc/UPyAtgPrwwJBrD
VSHlNfsQJ8ecq/JGQg2a8FGk5EzxrwCqG6POARPrPewemDlPciRKIJVYEkzZYO88
Z2neAIuEoQyInUWcOKHiaa+noE4w3SyURQIDAQABo14wXDAaBgNVHREEEzARhwR/
AAABgglsb2NhbGhvc3QwHQYDVR0OBBYEFEXnM2YN2wF4m3eLhBl8P6N1sNUpMB8G
A1UdIwQYMBaAFPPwTrePbR+Vm8DvefSR3rZHiYy1MA0GCSqGSIb3DQEBCwUAA4IB
AQCaOnBuCZt7fBJdviw5IilOH3dhkgCKdN71jFztzICz+5xSUe4bZUbm7AWuVAh+
J+NPcl3egt3aDdSakoRkRC2R2sDGg+qFlMMA56QwKSPwMKxzgPI6wh2TSo/X0+EG
gdf95EY3T2S9+CyXJEdcXM5xzdXmIYJIanLKq7tAaI56Luxx31Mk40UqEEfSead1
fdRmD/0EhgqtB/yVZSrDgw7GMVHdVbsGkQgs4ik1NCjGmQxIXuhu7dGii2jMUlZl
wiFpp3a3czCxLDlUdOsnUVLHN2nAaom9K2IWpllXfOcjfNrbQpdhLLdy7Z3T4ErV
HLeCsbjE0b+/KAi33Rx6+u+y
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
    try {
      let got = "";
      const s = tls.connect(options, () => console.log(label, "secure"));
      s.on("data", (d: Buffer) => { got += String(d); });
      s.on("error", () => console.log(label, "error"));
      s.on("close", () => {
        console.log(label, "close", got);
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
  await run("plain key", port, { cert, key });
  await run("locked key", port, { cert: ownCert, key: lockedKey, passphrase: "secret" });
  await run("buffers", port, { cert: Buffer.from(cert), key: Buffer.from(key) });
  await run("wrong passphrase", port, { cert: ownCert, key: lockedKey, passphrase: "nope" });
  await run("no passphrase", port, { cert: ownCert, key: lockedKey });
  await run("capped", port, { maxVersion: "TLSv1.2" });
  await run("floor", port, { minVersion: "TLSv1.3" });
  await run("bad version", port, { minVersion: "TLSv9" });
  server.close();
});
