// BigInt.asIntN / asUintN and left shifts around the 63 and 64 bit edges, where the word-sized path meets the general one.
const values = [
  0n, 1n, -1n, 2n, -2n, 127n, 128n, -128n, -129n, 255n, 256n, 4294967295n, 4294967296n, -4294967296n,
  2n ** 62n, 2n ** 63n - 1n, 2n ** 63n, -(2n ** 63n), -(2n ** 63n) - 1n, 2n ** 64n - 1n, 2n ** 64n, -(2n ** 64n),
  2n ** 64n + 5n, -(2n ** 64n) - 5n, 2n ** 96n + 7n, -(2n ** 128n) + 3n
]

for (const bits of [0, 1, 2, 8, 16, 31, 32, 33, 48, 63, 64, 65, 96]) {
  for (const v of values) {
    console.log(bits, String(v), String(BigInt.asIntN(bits, v)), String(BigInt.asUintN(bits, v)))
  }
}

for (const v of values) {
  const out = []
  for (const s of [0n, 1n, 7n, 8n, 31n, 32n, 62n, 63n, 64n, 65n, 100n, -1n, -64n]) out.push(String(v << s))
  console.log(String(v), out.join(' '))
}

for (const bytes of [1, 2, 4, 8]) {
  const bits = BigInt(bytes * 8)
  const min = -(1n << (bits - 1n))
  const max = (1n << (bits - 1n)) - 1n
  const umax = (1n << bits) - 1n
  for (const n of [min - 1n, min, max, max + 1n, umax, umax + 1n, BigInt(-1)]) {
    console.log(bytes, String(n), n < min, n > max, n < 0n, n > umax, String(n - min), String(max - n), String(BigInt.asUintN(bytes * 8, n)))
  }
}
