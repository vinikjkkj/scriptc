type M = { text: string; title?: string; description?: string; kind?: string; extra?: number }
function build(swap: boolean): M {
  const m: M = { text: 't' }
  m.kind = 'k'
  if (swap) m.description = 'd'
  m.title = 'T'
  if (!swap) m.description = 'd'
  return m
}
for (const s of [true, false]) {
  const m = build(s)
  console.log(JSON.stringify(m), Object.keys(m).join())
}
const u: M = { text: 'a', title: undefined }
const merged = { ...{ text: 'z', title: 'def' }, ...u }
console.log('title' in u, Object.keys(u).join(), JSON.stringify(merged), merged.title === undefined)
const sp: M = { ...u }
console.log('title' in sp, Object.keys(sp).join())
