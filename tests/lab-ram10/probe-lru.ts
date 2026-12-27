interface V { id: number; name: string }
function createLRU<Key, Value>(max: number) {
  const keyList: (Key | undefined)[] = new Array(max).fill(undefined);
  const valList: (Value | undefined)[] = new Array(max).fill(undefined);
  const next: number[] = new Array(max).fill(0);
  const prev: number[] = new Array(max).fill(0);
  let size = 0;
  return {
    set(k: Key, v: Value): void { keyList[size] = k; valList[size] = v; next[size] = size + 1; prev[size] = size - 1; size++; },
    get(i: number): Value | undefined { return valList[i]; },
    probe(): string { return String(keyList.length) + " " + String(keyList[max - 1]) + " " + String(next[max - 1]); },
  };
}
const all: ReturnType<typeof createLRU<string, V>>[] = [];
for (let c = 0; c < 10; c++) { const l = createLRU<string, V>(16000); l.set("a" + c, { id: c, name: "n" }); all.push(l); }
console.log(all[9]!.probe(), all[3]!.get(0)!.id);
setTimeout(() => console.log("done"), 4000);
