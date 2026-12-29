interface Resolved { jid: string; device: number }
interface Resolver { one: () => Promise<Resolved | undefined>; many: () => Promise<readonly Resolved[]> }
const resolver: Resolver = { one: async () => undefined, many: async () => [] };
resolver.many().then((r) => console.log(r.length));
