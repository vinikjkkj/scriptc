// Record values behind an index signature.
type Full = { id: string; n: number };
function build(): Record<string, Full> {
  return { k: { id: "a", n: 1 } };
}
const src = build();
const dst: Record<string, { id: string }> = src;
dst["k"]!.id = "z";
console.log(src["k"]!.id, dst["k"]!.id, JSON.stringify(dst));
