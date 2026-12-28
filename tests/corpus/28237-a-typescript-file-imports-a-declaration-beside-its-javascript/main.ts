import { AB, describe, MODE, type AbName } from './spec'
import { line } from './types'

const names: AbName[] = ['one', 'two']
for (const n of names) console.log(describe(AB[n]), line(AB[n], MODE.ON))
console.log(line(AB.one, MODE.OFF), Object.keys(AB).join(), Object.isFrozen(AB))
