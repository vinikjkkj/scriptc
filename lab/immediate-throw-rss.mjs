// 1,000,000 turns of an immediate chain whose every callback throws: resident size must not follow the turns.
import { readFileSync } from "node:fs";

const TURNS = 1000000;
let caught = 0;
let turn = 0;
let base = 0;

function rss() {
  const line = readFileSync("/proc/self/status", "utf8").split("\n").find((l) => l.startsWith("VmRSS"));
  return Number(line.replace(/[^0-9]/g, ""));
}

process.on("uncaughtException", () => {
  caught++;
});

function step() {
  turn++;
  if (turn === 20000) base = rss();
  if (turn < TURNS) {
    setImmediate(step);
    throw new Error("turn");
  }
  const grew = rss() - base;
  console.log("turns", turn, "caught", caught);
  console.log("flat", grew < 8192, "grew KB", grew);
}

setImmediate(step);
