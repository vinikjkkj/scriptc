// The async functions tsc emits below ES2017 (__awaiter over a generator), as CommonJS packages ship them.
const { Client, sum, later } = require("./lib.cjs");

async function main() {
  const c = new Client("c");
  console.log(await c.run(2));
  console.log(c.log.join("|"));
  try {
    await c.fail();
  } catch (e) {
    console.log("caught", e.message);
  }
  console.log(await c.wrapped());
  console.log(await sum([1, 2, 3]));
  const order = [];
  const tick = (async () => {
    for (let i = 0; i < 4; i++) {
      order.push("t" + i);
      await null;
    }
  })();
  await Promise.all([later(order, "a"), later(order, "b"), tick]);
  console.log(order.join(" "));
}

main();
