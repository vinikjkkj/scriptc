interface Resolved { jid: string; device: number }
interface Store { many: () => Resolved[]; later: () => Promise<Resolved[]> }
class Custom implements Store {
  many(): Resolved[] { return []; }
  async later(): Promise<Resolved[]> { return []; }
}
const literal: Store = { many: () => [], later: () => Promise.resolve([]) };
const s: Store = new Custom();
console.log(s.many().length + literal.many().length);
literal.later().then((r) => console.log(r.length));
