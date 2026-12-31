async function main() {
  try { await Promise.reject("plain reason"); } catch (e) { console.log(String(e)); }
}
void main();
