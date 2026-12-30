// 1,000,000 turns of an immediate chain with a set-and-cleared one beside each: resident size must not follow the turns.
import { readFileSync } from "node:fs";

const TURNS = 1000000;
let turn = 0;
let base = 0;

function rss() {
  const line = readFileSync("/proc/self/status", "utf8").split("\n").find((l) => l.startsWith("VmRSS"));
  return Number(line.replace(/[^0-9]/g, ""));
}

function step() {
  turn++;
  clearImmediate(setImmediate(() => console.log("cleared one ran")));
  if (turn === 20000) base = rss();
  if (turn < TURNS) {
    setImmediate(step);
    return;
  }
  const grew = rss() - base;
  console.log("turns", turn);
  console.log("flat", grew < 8192, "grew KB", grew);
}

setImmediate(step);
