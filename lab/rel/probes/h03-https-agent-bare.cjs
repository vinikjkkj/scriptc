const https = require("node:https");
const agent = new https.Agent();
https.get({ host: "127.0.0.1", port: 1, agent }, () => {}).on("error", (e) => console.log("error", e.code));
