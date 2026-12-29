interface Session { regId: number; prev: number[] }
function show(tag: string, s: Session): void {
  console.log(tag, Object.keys(s).join(","), JSON.stringify(s));
}
const open: Record<string, unknown> = { a: 1, regId: 6, prev: [6], b: 2 };
show("open", open as unknown as Session);
