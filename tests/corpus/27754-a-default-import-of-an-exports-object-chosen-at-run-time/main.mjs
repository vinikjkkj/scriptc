import createLog from "./log.cjs";

const on = createLog("on:agent");
const off = createLog("off:agent");
on("shown");
off("hidden");
console.log(on.enabled, off.enabled, typeof createLog);
