// The trim keeps one descriptor on /proc/self/statm. A program that closes it and takes its number must keep its own file intact, the trim
// must go on reading statm, and a spawned child must not have the descriptor. Linux only.
import { closeSync, openSync, readdirSync, readlinkSync, readSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

function statmFds(): number[] {
  const out: number[] = [];
  for (const name of readdirSync("/proc/self/fd")) {
    try {
      if (readlinkSync("/proc/self/fd/" + name).endsWith("/statm")) out.push(Number(name));
    } catch {
      // the descriptor of the listing itself is gone by now
    }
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
  await sleep(1000);
  const kept = statmFds();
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

  console.log("churned", churn());
  await sleep(1000);
  const buf = Buffer.alloc(3);
  const n = readSync(fd, buf, 0, 3, null);
  console.log("own", n, buf.toString());
  const again = statmFds();
  console.log("again", again.length, again.length === 1 && again[0] !== taken);
}

main();
