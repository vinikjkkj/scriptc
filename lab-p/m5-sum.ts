function f(): number {
  const a: any[] = []
  a.push({})
  let sum = 0
  for (const x of a) sum += 1
  return sum
}
console.log(f())
