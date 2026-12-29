// Record views of thousands of dynamic objects are built and dropped while a few stay live: a live view is still the one record of its
// object after the registry of views has been rebuilt many times, and a dropped one is built again from what its object holds now.
interface Entry { code: number; name: string }
const rows: unknown[] = []
for (let i = 0; i < 5000; i++) rows.push(JSON.parse(`{"code":${i},"name":"row-${i}"}`))
const kept = new Map<Entry, number>()
for (let i = 0; i < rows.length; i += 997) kept.set(rows[i] as Entry, i)
console.log(kept.size)
for (let pass = 0; pass < 4; pass++) {
  let same = 0
  let stale = 0
  const churn = new Map<Entry, number>()
  for (let i = 0; i < rows.length; i++) {
    const v = rows[i] as Entry
    churn.set(v, i)
    if (churn.get(rows[i] as Entry) === i) same++
    if (v.code !== i + pass) stale++
    churn.delete(v)
    v.code += 1
  }
  let held = 0
  for (const [view, i] of kept) if ((rows[i] as Entry) === view && kept.get(rows[i] as Entry) === i && view.code === i + pass + 1) held++
  console.log(pass, same, stale, held, churn.size, kept.size)
}
console.log(JSON.stringify(rows[997]), JSON.stringify(rows[4999]))
