// A generator function expression written into an `AsyncIterable<T> | Iterable<T>` slot yields at the slot's element type.
interface Msg {
  readonly id?: string | null;
  readonly n?: number | null;
}

interface Conversation {
  id?: string | null;
  name?: string | null;
  unreadCount?: number | null;
  archived?: boolean | null;
  messages?: Msg[] | null;
}

interface Thread {
  readonly jid: string;
  readonly name?: string;
  readonly unreadCount?: number;
  readonly archived?: boolean;
}

interface Threads {
  list(max: number): Promise<readonly Thread[]>;
}

type Source = (window: { readonly from: number }) => AsyncIterable<Conversation> | Iterable<Conversation>;

interface Options {
  readonly host?: { readonly coexHistorySource?: Source; readonly includePem?: boolean };
}

function createStoreSource(stores: { readonly threads: Threads }): Source {
  return async function* readStore(window) {
    const threads = await stores.threads.list(10);
    for (const thread of threads) {
      if (thread.jid === "skip") continue;
      const messages: Msg[] = [{ id: thread.jid, n: window.from }];
      yield {
        id: thread.jid,
        name: thread.name,
        unreadCount: thread.unreadCount,
        archived: thread.archived,
        messages,
      };
    }
  };
}

async function collect(source: Source): Promise<Conversation[]> {
  const out: Conversation[] = [];
  for await (const conversation of source({ from: 3 })) {
    if (!conversation.id) continue;
    out.push(conversation);
  }
  return out;
}

async function main(): Promise<void> {
  const threads: Threads = {
    list: async (max) => {
      const list: Thread[] = [{ jid: "a", name: "A" }];
      list.push({ jid: "skip" });
      list.push({ jid: "b", unreadCount: max, archived: true });
      return list;
    },
  };
  const options: Options = {};
  const source = options.host?.coexHistorySource ?? createStoreSource({ threads });
  console.log(JSON.stringify(await collect(source)));
}

main();
