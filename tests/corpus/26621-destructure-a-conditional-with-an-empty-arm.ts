// `const [a] = cond ? find(tags) : []` over a mapped-tuple result: the empty arm binds undefined, the filled arm runs only when cond holds.
interface Node {
  tag: string;
}
function findByTags<const T extends readonly string[]>(nodes: Node[], tags: T): { readonly [I in keyof T]: Node | undefined } {
  const out = new Array<Node | undefined>(tags.length);
  for (let i = 0; i < tags.length; i += 1) out[i] = nodes.find((n) => n.tag === tags[i]);
  return out as { readonly [I in keyof T]: Node | undefined };
}
function parse(nodes: Node[], legacy: boolean): string {
  const [first] = findByTags(nodes, ["pqkey"] as const);
  const [alias] = legacy ? findByTags(nodes, ["pq"] as const) : [];
  const [none, other] = legacy ? [] : findByTags(nodes, ["pqkey", "pq"] as const);
  console.log("alias", alias?.tag, "none", none?.tag, "other", other?.tag);
  const chosen = first ?? alias;
  if (chosen) {
    const [a, b] = findByTags(nodes, ["pqkey", "pq"] as const);
    return chosen.tag + ":" + (a?.tag ?? "-") + (b?.tag ?? "-");
  }
  return "none";
}
console.log(parse([{ tag: "pq" }], false), parse([{ tag: "pq" }], true), parse([{ tag: "pqkey" }], false));
