import * as https from "node:https";
import { HttpsProxyAgent } from "./proxy.mjs";

const agent = new HttpsProxyAgent("http://127.0.0.1:1");
const req = https.request({ host: "localhost", port: 1, path: "/", agent }, (res) => {
  console.log(res.statusCode);
});
req.on("error", () => console.log("error"));
req.end();
