// A keyed read of a record with many members goes through a constant lookup table instead of a chain of string compares: hits, misses, the names every
// object inherits, keys built at run time, numeric-like and non-ASCII keys.
type Entry = { readonly code: number; readonly label: string; readonly value: boolean | number | string }
const TABLE = {
  k00: { code: 0, label: 'a', value: false }, k01: { code: 1, label: 'b', value: 1 }, k02: { code: 2, label: 'c', value: 'two' },
  k03: { code: 3, label: 'd', value: true }, k04: { code: 4, label: 'e', value: 4 }, k05: { code: 5, label: 'f', value: 'five' },
  k06: { code: 6, label: 'g', value: false }, k07: { code: 7, label: 'h', value: 7 }, k08: { code: 8, label: 'i', value: 'eight' },
  k09: { code: 9, label: 'j', value: true }, k10: { code: 10, label: 'k', value: 10 }, k11: { code: 11, label: 'l', value: 'eleven' },
  k12: { code: 12, label: 'm', value: false }, k13: { code: 13, label: 'n', value: 13 }, k14: { code: 14, label: 'o', value: 'x' },
  k15: { code: 15, label: 'p', value: true }, k16: { code: 16, label: 'q', value: 16 }, k17: { code: 17, label: 'r', value: 'y' },
  k18: { code: 18, label: 's', value: false }, k19: { code: 19, label: 't', value: 19 }, k20: { code: 20, label: 'u', value: 'z' },
  k21: { code: 21, label: 'v', value: true }, k22: { code: 22, label: 'w', value: 22 }, k23: { code: 23, label: 'x', value: '' },
  k24: { code: 24, label: 'y', value: false }, k25: { code: 25, label: 'z', value: 25 }, k26: { code: 26, label: 'aa', value: 's' },
  k27: { code: 27, label: 'bb', value: true }, k28: { code: 28, label: 'cc', value: 28 }, k29: { code: 29, label: 'dd', value: 't' },
  k30: { code: 30, label: 'ee', value: false }, k31: { code: 31, label: 'ff', value: 31 }, k32: { code: 32, label: 'gg', value: 'u' },
  k33: { code: 33, label: 'hh', value: true }, k34: { code: 34, label: 'ii', value: 34 }, k35: { code: 35, label: 'jj', value: 'v' },
  k36: { code: 36, label: 'kk', value: false }, k37: { code: 37, label: 'll', value: 37 }, k38: { code: 38, label: 'mm', value: 'w' },
  k39: { code: 39, label: 'nn', value: true }, k40: { code: 40, label: 'oo', value: 40 }, k41: { code: 41, label: 'pp', value: 'q' },
  k42: { code: 42, label: 'qq', value: false }, k43: { code: 43, label: 'rr', value: 43 }, k44: { code: 44, label: 'ss', value: 'r' },
  k45: { code: 45, label: 'tt', value: true }, k46: { code: 46, label: 'uu', value: 46 }, k47: { code: 47, label: 'vv', value: 'p' },
  '12': { code: 112, label: 'twelve', value: 12 }, '7': { code: 107, label: 'seven', value: 7 }, 'ação': { code: 200, label: 'action', value: 'ç' },
  'a_much_longer_member_name_than_the_others_in_the_table': { code: 201, label: 'long', value: 1.5 },
}
type Name = keyof typeof TABLE
const WIDE = TABLE as Readonly<Record<Name, Entry>>

// an inherited name is undefined to a `.code` read in Node; compiled it throws instead (see row 27330): both are reported as absent
function read(name: string): string {
  try {
    const e = WIDE[name as Name]
    const code = e.code
    return code === undefined ? 'absent' : `${code} ${e.label} ${String(e.value)}`
  } catch (err) {
    return err instanceof TypeError ? 'absent' : 'other'
  }
}
let sum = 0
for (const name of Object.keys(TABLE)) sum += WIDE[name as Name].code
console.log(sum)
for (let i = 0; i < 50; i += 7) console.log(read('k' + (i < 10 ? '0' : '') + String(i)))
for (const name of ['12', String(3 * 4), '7', '012', '7.0', 'ação', 'acao', 'a_much_longer_member_name_than_the_others_in_the_table', 'a_much_longer_member_name_than_the_others_in_the_tabl', 'k48', 'K00', 'k0', 'k000', '', ' k00'])
  console.log(JSON.stringify(name), read(name))
for (const name of ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf']) console.log(name, read(name))
TABLE.k05.code = 500
console.log(read('k0' + '5'), WIDE.k05.code)
