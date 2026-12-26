function show(b: Blob): void {
  console.log(b.size, b.type, b instanceof Blob);
  b.arrayBuffer().then((a: ArrayBuffer) => console.log(Buffer.from(a).toString()));
  b.text().then((t: string) => console.log(t.length));
  b.slice(1).text().then((t) => console.log(t));
}
show(new Blob(["ab", "cd"], { type: "a/b" }));
