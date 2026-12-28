const t0 = Date.now()
globalThis.__scrPhaseTap = (name, ms) => {
  if (ms > 500) process.stderr.write(`PHASE +${Math.round((Date.now() - t0) / 1000)}s ${name} ${Math.round(ms)}ms\n`)
}
