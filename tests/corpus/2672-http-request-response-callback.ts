// The options-object response callback is part of request(), not just the
// URL-string row. Exercise both clients against a closed local port: the
// callback must compile even though connection refusal keeps it from firing.
import * as net from "node:net";
import * as http from "node:http";
import * as https from "node:https";

// A privileged port nothing serves. One taken with listen(0) and closed again is handed to the next listener, and
// a program running beside this one then answers where the refusal was expected.
const port = 1;
const plain = http.request(
  { hostname: "127.0.0.1", port, path: "/", method: "GET" },
  () => console.log("unexpected http response"),
);
plain.on("error", () => console.log("http refused"));
plain.on("close", () => {
  const secure = https.request(
    {
      hostname: "127.0.0.1",
      port,
      path: "/",
      method: "GET",
      rejectUnauthorized: false,
    },
    () => console.log("unexpected https response"),
  );
  secure.on("error", () => console.log("https refused"));
  secure.end();
});
plain.end();
