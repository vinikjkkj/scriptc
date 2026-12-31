// LAB (ram10): count, on Node (the same mysql2 source and values), the elements of the values.forEach in Connection.execute and repeats of the last 8.
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
const found = execSync(`find "${process.env.TREE}/.." -path '*/mysql2/lib/base/connection.js'`).toString().trim().split('\n')
const hook = `options.values.forEach((val) => {`
for (const f of found) {
  let s = readFileSync(f, 'utf8')
  if (!s.includes(hook)) { console.log('FECOUNT no hook in', f); continue }
  s = s.replace(hook, `__fe(options.values);\n      ${hook}`)
  s += `
const __S = { calls: 0, el: 0, rep8: 0, types: {}, len: {}, holes: 0, rep1: 0, rep3: 0 };
function __fe(v) {
  __S.calls++; __S.len[v.length] = (__S.len[v.length] || 0) + 1;
  const last = [];
  for (let i = 0; i < v.length; i++) {
    if (!(i in v)) { __S.holes++; continue; }
    const x = v[i]; __S.el++;
    const t = x === null ? 'null' : Buffer.isBuffer(x) ? 'Buffer' : typeof x === 'object' ? x.constructor.name : typeof x;
    __S.types[t] = (__S.types[t] || 0) + 1;
    if (last.includes(x)) __S.rep8++;
    if (last.length && last[last.length - 1] === x) __S.rep1++;
    if (last.slice(-3).includes(x)) __S.rep3++;
    last.push(x); if (last.length > 8) last.shift();
  }
}
process.on('exit', () => { process.stdout.write('FECOUNT ' + JSON.stringify(__S) + '\\n') });
`
  writeFileSync(f, s); console.log('FECOUNT patched', f)
}
