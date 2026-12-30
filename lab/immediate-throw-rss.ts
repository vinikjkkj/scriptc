// Every callback of the chain throws after queuing the next one; the handler keeps the loop going.
const TURNS = 1000000;
let turn = 0;
let caught = 0;
let base = 0;

process.on("uncaughtException", () => {
  caught++;
});

function step(): void {
  turn++;
  if (turn === 20000) base = process.memoryUsage().rss;
  if (turn < TURNS) {
    setImmediate(step);
    throw new Error("turn");
  }
  console.log("turns", turn, "caught", caught);
  console.log("flat", process.memoryUsage().rss - base < 16 * 1024 * 1024, "grew KB", Math.round((process.memoryUsage().rss - base) / 1024));
}

setImmediate(step);
