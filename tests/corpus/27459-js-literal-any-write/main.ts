import { reply } from "./lib.mjs";
console.log(reply(JSON.parse('{"kind":1,"proxy":{}}')));
console.log(reply(JSON.parse('{"kind":1,"proxy":{"ipaddress":"10.0.0.1"}}')));
console.log(reply(JSON.parse('{"kind":1,"proxy":{"ipaddress":7}}')));
console.log(reply(JSON.parse('{"kind":2}')));
