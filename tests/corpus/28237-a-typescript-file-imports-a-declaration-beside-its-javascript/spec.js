export const AB = Object.freeze({
  one: Object.freeze({ code: 1, name: 'one' }),
  two: Object.freeze({ code: 2, name: 'two' })
})

export const MODE = Object.freeze({ OFF: 0, ON: 1 })

export function describe(entry) {
  return entry.name + '#' + entry.code
}

console.log('spec evaluated')
