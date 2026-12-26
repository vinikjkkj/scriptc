// net.BlockList applied to connections: net.connect, createConnection, new net.Socket and a server's accept refuse
// what the list holds, a multi-address dial skips only the blocked addresses, and an address the list does not hold
// still connects. tls.connect does not consult the list, as in Node.
import * as net from "node:net";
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

const blockLoop = new net.BlockList();
blockLoop.addAddress("127.0.0.1");
const blockOther = new net.BlockList();
blockOther.addSubnet("10.0.0.0", 8);
const blockSix = new net.BlockList();
blockSix.addAddress("::1", "ipv6");

function watch(label: string, socket: net.Socket): Promise<void> {
  return new Promise((resolve) => {
    socket.on("connect", () => {
      console.log(label, "connect");
    });
    socket.on("data", (chunk) => {
      console.log(label, "data", chunk.toString());
    });
    socket.on("error", (e: Error & { code?: string }) => {
      console.log(label, "error", e.code, e.message);
    });
    socket.on("close", (hadError) => {
      console.log(label, "close", hadError);
      resolve();
    });
  });
}

const twoAddresses: net.LookupFunction = (hostname, options, callback) => {
  callback(null, [{ address: "::1", family: 6 }, { address: "127.0.0.1", family: 4 }]);
};

async function main(port: number, securePort: number, denyingPort: number): Promise<void> {
  await watch("blocked", net.connect({ port, host: "127.0.0.1", blockList: blockLoop }));
  await watch("control", net.connect({ port, host: "127.0.0.1", blockList: blockOther }));
  await watch("createConnection", net.createConnection({ port, host: "127.0.0.1", blockList: blockLoop }));
  const own = new net.Socket({ blockList: blockLoop });
  const ownDone = watch("socket", own);
  own.connect(port, "127.0.0.1");
  await ownDone;
  await watch("second address", net.connect({ port, host: "two.test", lookup: twoAddresses, autoSelectFamily: true, blockList: blockSix }));
  const both = new net.BlockList();
  both.addAddress("127.0.0.1");
  both.addAddress("::1", "ipv6");
  await watch("all blocked", net.connect({ port, host: "two.test", lookup: twoAddresses, autoSelectFamily: true, blockList: both }));
  await watch("tls blocked", tls.connect({ port: securePort, host: "127.0.0.1", rejectUnauthorized: false, blockList: blockLoop } as {}));
  await watch("tls control", tls.connect({ port: securePort, host: "127.0.0.1", rejectUnauthorized: false, blockList: blockOther } as {}));
  await watch("denying server", net.connect(denyingPort, "127.0.0.1"));
  const wrong: any = JSON.parse('{"host":"127.0.0.1","blockList":{}}');
  wrong.port = port;
  try {
    net.connect(wrong);
  } catch (e) {
    const err = e as Error & { code?: string };
    console.log("wrong", err.name, err.code, err.message);
  }
}

const server = net.createServer((socket) => {
  socket.end("plain");
});
const secure = tls.createServer({ key, cert }, (socket) => {
  socket.end("secure");
});
const denying = net.createServer({ blockList: blockLoop }, (socket) => {
  console.log("a blocked peer reached the handler");
  socket.end();
});
server.listen(0, "127.0.0.1", () => {
  secure.listen(0, "127.0.0.1", () => {
    denying.listen(0, "127.0.0.1", async () => {
      await main(server.address().port, secure.address().port, denying.address().port);
      server.close();
      secure.close();
      denying.close();
    });
  });
});
