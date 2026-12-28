// Live data that only grows, one candidate and a silence after every step: the weight pass runs when the live nodes have grown by a quarter,
// not after every step (tests/harness/idle-collect.test.ts counts the passes).
class Store {
  items: Item[] = [];
  again: Store | null = null;
}

class Item {
  owner: Store;
  v: number;
  constructor(owner: Store, v: number) {
    this.owner = owner;
    this.v = v;
  }
}

const quiet = (ms: number): Promise<void> => new Promise((done) => setTimeout(() => done(), ms));

async function main(): Promise<void> {
  const store = new Store();
  for (let step = 0; step < 12; step++) {
    for (let i = 0; i < 100000; i++) store.items.push(new Item(store, i));
    store.again = store;
    store.again = null;
    await quiet(7000);
  }
  let sum = 0;
  for (const item of store.items) sum = (sum + item.v + item.owner.items.length) % 1000003;
  console.log("grown", store.items.length, sum);
}
void main();
