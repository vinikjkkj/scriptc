import { writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
const c = new AbortController();
writeFileSync("x", "y");
void writeFile("x", "y", { signal: c.signal });
