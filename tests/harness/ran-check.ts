/* CI reporter: the files this shard was given must be the files that RAN. A file that throws while it is imported, a worker that dies and a
 * test left without a result all turn the job red and are named (a worker death that takes vitest down is red by itself, with no names). With the exact partition of the files over the shards (shard.test.ts), "every
 * job ran its own" is "every file ran exactly once". The list comes from the sequencer (vitest.config.ts); SCRIPTC_RAN_EXPECT (comma separated,
 * root-relative) replaces it for the controls in ran-check.test.ts. */
import type { File, Task } from "vitest";
import type { Reporter, Vitest } from "vitest/node";

export default class RanCheck implements Reporter {
  private root = "";

  onInit(ctx: Vitest): void {
    this.root = ctx.config.root.replace(/\\/g, "/");
  }

  onFinished(files: File[] = []): void {
    const given = process.env["SCRIPTC_RAN_EXPECT"]?.split(",") ?? (globalThis as { __scriptcAssigned?: string[] }).__scriptcAssigned;
    if (given === undefined) return;
    const ran = new Set<string>();
    let tests = 0;
    const complete = (task: Task): boolean => {
      if (task.mode === "skip" || task.mode === "todo") return true;
      if (task.type === "suite") return task.tasks.every(complete);
      tests += 1;
      return task.result?.state === "pass" || task.result?.state === "fail";
    };
    for (const file of files) {
      // a file with no task at all never got as far as declaring one
      if (file.tasks.length > 0 && file.tasks.every(complete)) ran.add(file.filepath.replace(/\\/g, "/").slice(this.root.length + 1));
    }
    const missing = given.filter((path) => !ran.has(path));
    console.log(`shard-ran: given=${given.length} ran=${given.length - missing.length} tests=${tests}`);
    if (missing.length === 0) return;
    console.log(`shard-ran: NOT RUN ${missing.join(" ")}`);
    process.exitCode = 1;
  }
}
