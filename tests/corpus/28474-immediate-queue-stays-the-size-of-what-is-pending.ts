// A chain that always queues the next immediate, set-and-clear pairs beside it, and a mass of them cleared in one turn.
const TURNS = 200000;
let turn = 0;

function step(): void {
  turn++;
  clearImmediate(setImmediate(() => console.log("cleared one ran")));
  if (turn < TURNS) {
    setImmediate(step);
    return;
  }
  console.log("turns", turn);

  const many: ReturnType<typeof setImmediate>[] = [];
  for (let i = 0; i < 100000; i++) many.push(setImmediate(() => console.log("cleared one ran")));
  const from = Date.now();
  for (let i = many.length - 1; i >= 0; i--) clearImmediate(many[i]);
  console.log("cleared quickly", Date.now() - from < 1000);
  setImmediate(() => console.log("after"));
}

setImmediate(step);
