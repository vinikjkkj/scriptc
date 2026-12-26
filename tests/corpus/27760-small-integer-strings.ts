// String(n), templates and number property keys over small integers and their neighbours, typed and untyped.
const values: number[] = [0, -0, 1, 9, 10, 99, 100, 255, 256, 999, 1000, 1001, 1023, 1024, -1, -10, -999, 0.5, 999.5, 1e21, NaN, Infinity, -Infinity]
for (const n of values) {
  const u: unknown = JSON.parse(JSON.stringify([n]) === "[null]" ? "[0]" : JSON.stringify([n]))
  const d = (u as number[])[0]!
  console.log(String(n), `${n}`, n.toString(), String(d), `${d}`, n + "", String(n).length)
}
const bag: Record<string, number> = JSON.parse("{}")
for (let i = 0; i < 1005; i += 1) bag[i] = i
console.log(Object.keys(bag).length, bag[0], bag["999"], bag["1000"], bag[1004], Object.keys(bag).slice(0, 12).join(","))
const table: unknown = JSON.parse('{"0":"zero","7":"seven","300":"three hundred"}')
for (const k of [0, 7, 300, 8]) console.log(k, (table as Record<number, string>)[k])
let joined = ""
for (let i = 995; i < 1005; i += 1) {
  let s = String(i)
  s += "x"
  joined += s + String(i).toUpperCase() + String(i).padStart(5, "0") + ";"
}
console.log(joined)
const seen = new Map<string, number>()
for (let r = 0; r < 3; r += 1) for (let i = 0; i < 20; i += 1) seen.set(String(i), (seen.get(`${i}`) ?? 0) + 1)
console.log(seen.size, seen.get("0"), seen.get("19"))
