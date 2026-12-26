// The integer range check a database driver runs per bound parameter: BigInt(number), shifts, negation, subtraction and compares, at the edges
// of every width, at 2^53 and beyond, and for negative zero.
function fits(n: bigint, bytes: number, unsigned: boolean): boolean {
  const bits = BigInt(bytes * 8)
  const min = unsigned ? 0n : -(1n << (bits - 1n))
  const max = unsigned ? (1n << bits) - 1n : (1n << (bits - 1n)) - 1n
  return n >= min && n <= max
}
const numbers = [0, -0, 1, -1, 8, 16, 32, 63, 64, 65, 127, 128, 255, 256, -128, -129, 2147483647, 2147483648, -2147483648, -2147483649, 4294967295, 4294967296, 9007199254740991, 9007199254740992, -9007199254740992, 2 ** 63, -(2 ** 63), 2 ** 64]
for (const v of numbers) {
  const n = BigInt(v)
  const row: string[] = [String(n)]
  for (const bytes of [1, 4, 8]) row.push(`${fits(n, bytes, false)}/${fits(n, bytes, true)}`)
  console.log(row.join(" "), n === 0n, -n, n - n, n - 1n, 1n - n)
}
const big = (1n << 63n) - 1n
console.log(big, fits(big, 8, false), fits(big + 1n, 8, false), fits(big + 1n, 8, true), BigInt(9007199254740992) - BigInt(-9007199254740992))
const pairs: bigint[] = [0n, 1n, -1n, 64n, -64n, 4294967296n, -4294967296n, 18446744073709551616n]
for (const a of pairs) console.log(pairs.map((b) => String(a - b)).join(","))
let total = 0n
for (let i = 0; i < 200; i += 1) {
  const w = BigInt(i % 70)
  total += w - BigInt(64) + (1n << w)
  total -= 1n << w
}
console.log(total, BigInt(0) === 0n, BigInt(64) + BigInt(64), BigInt(2) ** BigInt(10))
