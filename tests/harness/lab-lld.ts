// lab: this lane has no lld; installed before linker-orders.ts looks for it
import { execFileSync } from "node:child_process";
execFileSync("sudo", ["apt-get", "install", "-y", "lld"]);
