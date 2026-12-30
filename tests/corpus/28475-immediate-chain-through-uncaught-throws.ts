// Every callback of the chain throws after queuing the next one; the handler keeps the loop going.
const TURNS = 20000;
let turn = 0;
let caught = 0;

process.on("uncaughtException", () => {
  caught++;
});

function step(): void {
  turn++;
  if (turn < TURNS) {
    setImmediate(step);
    throw new Error("turn");
  }
  console.log("turns", turn, "caught", caught);
}

setImmediate(step);
