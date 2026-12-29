// LAB ONLY: leave as soon as the program text has been emitted.
import { writeSync } from 'node:fs'
globalThis.__scrPhaseTap = (n) => {
  if (n === 'emit.c' || n === 'emit.llvm') { writeSync(2, `EMITTED ${n}\n`); process.exit(0) }
}
