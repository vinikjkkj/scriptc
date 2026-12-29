const either: string | Uint8Array = process.argv.length > 100 ? "text" : new Uint8Array([9, 8]);
console.log(typeof either);
function show(data: string | Uint8Array): void {
  console.log(typeof data, data.length);
}
show(either);
show("ab");
