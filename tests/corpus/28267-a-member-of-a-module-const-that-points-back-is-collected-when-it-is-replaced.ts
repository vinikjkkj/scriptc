// A module const and its member hold each other; replacing the member leaves the old one in a ring through the const alone, and it must be
// collected while the program runs. The same one level down, where the replaced object is a member of a member.
interface Holder { cur: Item | null; deep: { cur: Item | null } }
interface Item { back: Holder; buf: Buffer; n: number }
const holder: Holder = { cur: null, deep: { cur: null } }
const dynHolder: any = { cur: null }
let sum = 0
function once(i: number): void {
  holder.cur = { back: holder, buf: Buffer.alloc(256 * 1024, i & 255), n: i }
  holder.deep.cur = { back: holder, buf: Buffer.alloc(256 * 1024, i & 255), n: i + 1 }
  const item: any = { back: null, buf: Buffer.alloc(512 * 1024, i & 255), n: i + 2 }
  item.back = dynHolder
  dynHolder.cur = item
  sum += holder.cur.back.deep.cur!.n + holder.cur.buf[1]! + dynHolder.cur.back.cur.n
}
let i = 0
function batch(): void {
  for (let k = 0; k < 200; k++) once(i++)
  if (i < 3000) setTimeout(batch, 0)
  else console.log(sum, holder.cur!.n, holder.deep.cur!.n, dynHolder.cur.n, process.resourceUsage().maxRSS < 1.2e6)
}
setTimeout(batch, 0)
