function f(round: number): string {
  let sum = 0
  for (let i = 0; i < 3; i++) sum += 1
  console.log(sum)
  return "ok " + round
}
console.log(f(0))
