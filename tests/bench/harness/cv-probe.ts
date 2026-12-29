class Tag { name = "t" }
const tag = (new Tag() as any) as { name: string };
console.log(tag.name);
interface Msg { num?: number | null }
const Message: any = function (this: any) {};
Message.prototype.num = null;

/* where the member's own type is checked: a literal, a parsed and a null-prototype object at the cast; an instance at the read */
function probe(label: string, make: () => any): void {
  let v: Msg;
  try { v = make(); } catch { console.log(label, "threw at cast"); return; }
  try { console.log(label, "read", v.num); } catch { console.log(label, "threw at read"); }
}
probe("instance", () => { const m: any = new Message(); m.num = "x"; return m; });
probe("literal", () => ({ num: "x" }) as any);
probe("parsed", () => JSON.parse('{"num":"x"}'));
probe("nullproto", () => { const o: any = Object.create(null); o.num = "x"; return o; });
probe("plainproto", () => { const proto: any = {}; proto.num = "x"; return Object.create(proto); });
