// The trim keeps one descriptor on /proc/self/statm. A program that closes it and takes its number must keep its own file intact, the trim
// must go on reading statm, and a spawned child must not have the descriptor. Linux only.
// Arguments: the own file, the file whose appearance says a trim window was printed after "taken", and how long to wait for either event.
import { closeSync, existsSync, openSync, readSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

// read by a child, from this process's own table ($PPID of the shell): the numbers that point at a statm
function statmFds(): number[] {
  const r = spawnSync("sh", ["-c", "ls -l /proc/$PPID/fd"]);
  const out: number[] = [];
  for (const line of String(r.stdout).split("\n")) {
    const at = line.indexOf(" -> ");
    if (at < 0 || !line.endsWith("/statm")) continue;
    const head = line.slice(0, at).split(" ");
    out.push(Number(head[head.length - 1]));
  }
  return out;
}

function churn(): number {
  let keep: string[] = [];
  for (let i = 0; i < 20000; i++) keep.push("x".repeat(100) + i);
  const n = keep.length;
  keep = [];
  return n + keep.length;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  console.log("churned", churn());
  // the descriptor exists from the first due trim on: wait for it, not for a time
  const wait = Number(process.argv[4]);
  let deadline = Date.now() + wait;
  await sleep(250);
  let kept = statmFds();
  while (kept.length !== 1 && Date.now() < deadline) {
    await sleep(250);
    kept = statmFds();
  }
  console.log("kept", kept.length, kept.length === 1 && kept[0]! >= 1000);
  if (kept.length !== 1) return;
  const taken = kept[0]!;

  const child = spawnSync("sh", ["-c", "ls -l /proc/self/fd"]);
  console.log("child", child.status, String(child.stdout).includes("statm"));

  closeSync(taken);
  writeFileSync(process.argv[2]!, "own file\n");
  let fd = -1;
  while (fd < taken) fd = openSync(process.argv[2]!, "r");
  console.log("took", fd === taken);

  console.error("taken");
  console.log("churned", churn());
  // the gate may put a window off (16 windows at most): the test says when one was printed
  deadline = Date.now() + wait;
  while (!existsSync(process.argv[3]!) && Date.now() < deadline) await sleep(250);
  console.log("window", existsSync(process.argv[3]!));
  const buf = Buffer.alloc(3);
  const n = readSync(fd, buf, 0, 3);
  console.log("own", n, buf.toString());
  const again = statmFds();
  console.log("again", again.length, again.length === 1 && again[0] !== taken);
}

main();
