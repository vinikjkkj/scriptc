// Loaded into the Node arm: on SIGUSR2, what stays after a forced collection.
import { appendFileSync } from "node:fs";

process.on("SIGUSR2", () => {
  globalThis.gc();
  globalThis.gc();
  appendFileSync(process.env.ZAPO_MEM_OUT, `${JSON.stringify(process.memoryUsage())}\n`);
});
