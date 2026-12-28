function f(): void {
  const a: unknown[] = []
  a.push({})
  for (const x of a) console.log(typeof x)
}
f()
