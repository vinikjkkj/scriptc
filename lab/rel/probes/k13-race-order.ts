let done!: (n: number) => void;
const p = new Promise<number>((r) => { done = r; });
const log: string[] = [];
async function waiter() { await p; log.push("await"); }
void waiter();
p.then(() => log.push("then"));
Promise.all([p, Promise.resolve(1)]).then(() => log.push("all"));
Promise.race([p, new Promise<number>(() => {})]).then(() => log.push("race"));
void waiter();
done(1);
setTimeout(() => console.log(log.join(">")), 10);
