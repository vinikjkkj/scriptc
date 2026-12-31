import * as https from "node:https";
class Client {
  agent = new https.Agent({ keepAlive: false, maxSockets: 4 });
  get(): void {
    https.get({ host: "127.0.0.1", port: 1, agent: this.agent }, () => {}).on("error", (e: any) => console.log("error", e.code));
  }
}
new Client().get();
