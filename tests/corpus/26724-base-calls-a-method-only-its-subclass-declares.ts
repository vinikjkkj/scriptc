// The template-method shape in JavaScript (agent-base's createSocket calls
// this.connect, which only the subclass defines): the base class never
// declares the method, and Node finds it on the instance.
import { Sub, Other } from "./fixtures/26724-template/sub.cjs";

const s = new Sub();
console.log(s.run("a"));
console.log(s.options());
s.later("b").then((v: any) => console.log(v));
console.log(new Other().run("c"));
console.log(s.listen());
