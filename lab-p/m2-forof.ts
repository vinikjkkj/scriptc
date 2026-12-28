function f(): void {
  const a: any[] = []
  a.push({})
  for (const x of a) console.log(typeof x)
}
f()
