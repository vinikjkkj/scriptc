// Sources built from async generator function expressions, consumed inside an async generator, stored in a class and behind null.
interface Window {
  readonly from: number;
  readonly to: number;
}

interface Conversation {
  readonly id: string;
  readonly at: number;
}

type HistorySource = (window: Window) => AsyncIterable<Conversation> | Iterable<Conversation>;

const EMPTY: HistorySource = () => [];

function storeSource(store: Map<string, number>): HistorySource {
  return async function* readStore(window) {
    for (const [id, at] of store) {
      await null;
      if (at < window.from || at > window.to) continue;
      yield { id, at };
    }
  };
}

class Coordinator {
  private readonly source: HistorySource;
  constructor(source?: HistorySource) {
    this.source = source ?? EMPTY;
  }
  async collect(window: Window): Promise<string[]> {
    const out: string[] = [];
    for await (const conversation of this.source(window)) {
      if (!conversation.id) continue;
      out.push(conversation.id + "@" + conversation.at);
    }
    return out;
  }
  async *ids(window: Window): AsyncGenerator<string> {
    for await (const { id } of [await this.collect(window)].map((list) => ({ id: list.join("+") }))) {
      yield id;
    }
  }
  async *relay(window: Window): AsyncGenerator<string> {
    for await (const conversation of this.source(window)) {
      yield conversation.id;
    }
  }
  async first(window: Window): Promise<string> {
    outer: for (let round = 0; round < 2; round++) {
      for await (const conversation of this.source(window)) {
        if (round === 0) break;
        return conversation.id;
      }
    }
    return "none";
  }
}

async function main(): Promise<void> {
  const store = new Map<string, number>([["a", 1], ["b", 5], ["c", 9]]);
  const window: Window = { from: 2, to: 9 };
  for (const coordinator of [new Coordinator(), new Coordinator(storeSource(store)), new Coordinator(() => [{ id: "z", at: 3 }])]) {
    console.log((await coordinator.collect(window)).join(","), await coordinator.first(window));
    for await (const id of coordinator.relay(window)) console.log("relay", id);
  }
}

main();
