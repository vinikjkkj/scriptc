// entries.mjs (LAB, Node only, --import): at the end of every idle window, the entries of every live Map and Set, summed by the source line that made it
const reg = []
for (const name of ['Map', 'Set']) {
  const B = globalThis[name]
  globalThis[name] = class extends B {
    constructor(...a) {
      super(...a)
      const at = (new Error().stack.split('\n')[2] ?? '').trim()
      if (/zapo|src|dist/.test(at) && !/node:internal/.test(at)) reg.push([new WeakRef(this), `${name} ${at.replace(/^at /, '').replace(/\(?file:\/\/\S*?packages\//, '(').slice(0, 150)}`])
    }
  }
}
const log = console.log
console.log = (...a) => {
  log(...a)
  const m = /^@@IDLE (\S+) end/.exec(String(a[0]))
  if (!m) return
  const by = new globalThis.Array()
  const sum = {}
  for (const [ref, at] of reg) { const o = ref.deref(); if (o === undefined) continue; const s = (sum[at] ??= [0, 0]); s[0] += o.size; s[1] += 1 }
  for (const [at, [n, k]] of Object.entries(sum).sort((x, y) => y[1][0] - x[1][0]).slice(0, 45)) if (n >= 20) by.push(`ENT|${m[1]}|${n}|${k}|${at}`)
  log(by.join('\n'))
}
