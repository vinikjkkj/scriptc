import * as http from "node:http";
import { once, EventEmitter } from "node:events";
const agent = new http.Agent({ keepAlive: true });
const e = new EventEmitter();
setTimeout(() => e.emit("x", 5), 1);
once(e, "x").then((v) => {
  console.log(v[0], typeof agent.getName);
  agent.destroy();
});
