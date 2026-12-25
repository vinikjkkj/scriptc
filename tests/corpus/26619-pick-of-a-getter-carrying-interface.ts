// A getter-carrying session passed where a Pick of its interface is expected: the same object, each read running the getter.
interface Cache {
  size(): number;
}
interface Session {
  readonly auth: string;
  readonly list: Cache;
  readonly other: Cache;
}
let generation = 1;
function session(): Session {
  return {
    auth: "a",
    get list() {
      console.log("get list", generation);
      const g = generation;
      return { size: () => g };
    },
    get other() {
      return { size: () => -generation };
    },
  };
}
class Coordinator {
  private readonly stores: Pick<Session, "auth" | "list">;
  constructor(stores: Pick<Session, "auth" | "list">) {
    this.stores = stores;
  }
  size(): number {
    return this.stores.list.size();
  }
}
const s = session();
const c = new Coordinator(s);
console.log(c.size());
generation = 2;
console.log(c.size(), s.other.size());
