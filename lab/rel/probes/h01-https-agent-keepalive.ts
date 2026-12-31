import * as https from "node:https";
const agent = new https.Agent({ keepAlive: true });
const req = https.request({ host: "127.0.0.1", port: 1, path: "/", agent }, () => {});
req.on("error", (e: any) => console.log("error", e.code));
req.end();
