class A { options = { x: 1 }; a = 1 }
class B { options = { x: 2 }; b = 2 }
const agent = process.argv.length > 9 ? new A() : new B();
(agent as unknown as { options: { x: number } }).options.x = 3; console.log(agent.options.x);
