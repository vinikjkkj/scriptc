// http and https Agent.prototype.getName called on another agent, as a proxy agent keys its pools.
import * as http from "node:http";
import * as https from "node:https";
class A extends http.Agent {
  getName(o) {
    if (o.secure) return https.Agent.prototype.getName.call(this, o);
    return http.Agent.prototype.getName.call(this, o);
  }
}
const a = new A();
console.log(a.getName({ host: "h", port: 1 }));
console.log(a.getName({ host: "h", port: 443, secure: true, rejectUnauthorized: false, servername: "s", family: 4 }));
console.log(a.getName({}));
