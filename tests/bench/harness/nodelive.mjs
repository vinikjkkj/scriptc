// nodelive.mjs (LAB): in the bench process only, a forced collection every 200 ms and the live bytes after it.
import { appendFileSync } from 'node:fs'
if (process.argv[1]?.endsWith('messaging.bench.ts') && process.env.LIVE_OUT) {
  setInterval(() => {
    global.gc()
    const m = process.memoryUsage()
    appendFileSync(process.env.LIVE_OUT, `${Date.now()} ${m.heapUsed + m.external}\n`)
  }, 200).unref()
}
