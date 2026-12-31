import https from "node:https";
const agent = new https.Agent({ rejectUnauthorized: false });
https.get({ host: "127.0.0.1", port: 1, agent }, () => {}).on("error", (e: any) => console.log("error", e.code));
