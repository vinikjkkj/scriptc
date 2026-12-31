import * as https from "node:https";
https.get({ host: "127.0.0.1", port: 1 }, () => {}).on("error", (e: any) => console.log("error", e.code));
