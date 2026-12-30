import { Worker, isMainThread } from "node:worker_threads";
if (isMainThread) {
  const w = new Worker(new URL(import.meta.url));
  w.on("exit", () => console.log("done"));
} else {
  console.log("in the worker");
}
