// The copy of a record that literals build in two orders keeps the source's order, with a conditional spread beside it.
function make(flip: boolean): { a: number; b: number } {
  return flip ? { b: 2, a: 1 } : { a: 1, b: 2 };
}
for (const flip of [false, true]) {
  for (const on of [true, false]) {
    const src = make(flip);
    const after = { ...src, ...(on ? { c: 3 } : {}), d: 4 };
    const around = { e: 0, ...(on ? { f: 5 } : {}), ...src, g: 6 };
    console.log(Object.keys(after).join(","), JSON.stringify(after));
    console.log(Object.keys(around).join(","), JSON.stringify(around));
  }
}
