const src: Record<string, unknown> = JSON.parse('{"id":"i","extra":1}');
interface Named { id: string }
const n = src as unknown as Named;
console.log(JSON.stringify(n));
