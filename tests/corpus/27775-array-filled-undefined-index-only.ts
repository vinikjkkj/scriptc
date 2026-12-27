// `new Array(n).fill(undefined)` on a local that is only indexed: unwritten slots read as undefined.
interface Entry {
  id: number;
  name: string;
}

function createRing<V>(max: number) {
  const keys: (string | undefined)[] = new Array(max).fill(undefined);
  const vals: (V | undefined)[] = new Array(max).fill(undefined);
  let size = 0;
  return {
    set(key: string, val: V): void {
      keys[size % max] = key;
      vals[size % max] = val;
      size++;
    },
    key(i: number): string | undefined {
      return keys[i];
    },
    val(i: number): V | undefined {
      return vals[i];
    },
    drop(i: number): void {
      keys[i] = undefined;
      vals[i] = undefined;
    },
    clearFrom(i: number): void {
      keys.fill(undefined, i);
      vals.fill(undefined, i);
    },
    resize(n: number): number {
      keys.length = n;
      vals.length = n;
      return keys.length;
    },
  };
}

const ring = createRing<Entry>(16000);
console.log(String(ring.key(0)), String(ring.val(15999)));
ring.set("a", { id: 1, name: "one" });
ring.set("b", { id: 2, name: "two" });
console.log(ring.key(0), ring.val(1)!.name, String(ring.key(2)), String(ring.val(9000)));
ring.drop(0);
console.log(String(ring.key(0)), String(ring.val(0)), ring.key(1));
ring.clearFrom(1);
console.log(String(ring.key(1)), String(ring.val(1)));
console.log(ring.resize(4), ring.resize(20000), String(ring.key(19999)), String(ring.val(3)));
ring.set("c", { id: 3, name: "three" });
console.log(ring.key(2), ring.val(2)!.id);

function held(rounds: number): number {
  let sum = 0;
  for (let r = 0; r < rounds; r++) {
    const slots: ({ at: number; self: null } | undefined)[] = new Array(3000).fill(undefined);
    slots[r] = { at: r, self: null };
    const got = slots[r];
    sum += got === undefined ? 0 : got.at;
    slots[r] = undefined;
  }
  return sum;
}
console.log(held(50));
