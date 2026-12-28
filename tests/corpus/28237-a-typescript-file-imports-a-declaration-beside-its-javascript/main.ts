import { AB, describe, MODE } from './spec.js'
import type { AbEntry, AbName, Mode } from './spec.js'

function line(entry: AbEntry, mode: Mode): string {
  return mode === 1 ? entry.name : '-'
}

const names: AbName[] = ['one', 'two']
for (const n of names) console.log(describe(AB[n]), line(AB[n], MODE.ON))
console.log(line(AB.one, MODE.OFF), Object.keys(AB).join())
