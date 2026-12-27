import { Agent } from "./base.ts";

class Named extends Agent {
  kind(): string {
    return "named";
  }
}

const a = new Named({ keepAlive: true });
console.log(a.kind(), a.keepAlive, a.label);
a.label = "set";
console.log(a.label);
a.destroy();
