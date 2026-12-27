// The Node arm's live heap after a forced collection, on the signal the peer sends at the end of each round.
import v8 from "node:v8";
import vm from "node:vm";

v8.setFlagsFromString("--expose-gc");
const gc = vm.runInNewContext("gc");
process.on("SIGUSR2", () => {
  gc();
  gc();
  const m = process.memoryUsage();
  process.stderr.write(`NODEHEAP kind=${process.env.ZAPO_KIND} sessions=${process.env.ZAPO_SESSIONS} heapUsedKB=${m.heapUsed >> 10} externalKB=${m.external >> 10}\n`);
});
