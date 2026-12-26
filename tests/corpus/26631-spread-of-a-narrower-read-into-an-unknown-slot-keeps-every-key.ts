// A value read through a narrower interface and spread into an `unknown` slot keeps every own key of the object, not only the
// ones the narrower type names (zapo message/context-info.ts `mergeContextInfo`).
interface Info { q?: number | null; f?: boolean | null }
interface Carrier { contextInfo?: Info | null }
interface Ext { text?: string | null; contextInfo?: Info | null }
interface M { conversation?: string | null; ext?: Ext | null }
function merge(message: M, proto: Info): M {
  const next: M = { ...message };
  if (typeof next.conversation === "string" && !next.ext) {
    next.ext = { text: next.conversation };
    delete next.conversation;
  }
  const key = "ext".length > 0 ? "ext" : "x";
  const target = (next as Record<string, Carrier>)[key]!;
  (next as Record<string, unknown>)[key] = { ...target, contextInfo: { ...target.contextInfo, ...proto } };
  return next;
}
const b = merge({ conversation: "yo" }, { q: 2 });
console.log(b.ext?.text, b.ext?.contextInfo?.q, b.conversation);
const c = merge({ ext: { text: "hi", contextInfo: { f: true } } }, { q: 3 });
console.log(c.ext?.text, c.ext?.contextInfo?.q, c.ext?.contextInfo?.f);
