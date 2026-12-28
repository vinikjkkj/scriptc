/* `a?.b` over a plain local reads the union and its record where they live. Each case rewrites, drops or shares what the chain reads. */
type Cred = { meJid?: string; meLid?: string; list: string[]; name(): string };
const suffix = String(process.argv.length > 99 ? "x" : "y");

function make(n: number): Cred {
  const tag = "c" + n + suffix;
  return { meJid: tag + "@jid", meLid: n % 2 === 0 ? undefined : tag + "@lid", list: [tag], name: () => tag };
}

function pick(n: number): Cred | undefined {
  return n % 3 === 0 ? undefined : make(n);
}

function inLoop(): string {
  const cred = pick(1);
  const none = pick(0);
  const seen: string[] = [];
  for (let i = 0; i < 40; i += 1) {
    const jid = cred?.meJid;
    const lid = cred?.meLid;
    const list = cred?.list;
    if (i === 39) seen.push(`${jid} ${lid} ${list?.join()} ${cred?.name()} ${none?.meJid} ${none?.name()}`);
  }
  return seen.join();
}

function argumentRewritesTheReceiver(): string {
  let cred: Cred | undefined = pick(2);
  const sink = (a: string, b: number): string => a + b;
  const first = cred?.meJid;
  const kept = cred?.list.concat(((cred = undefined), ["after"]));
  let other: Cred | undefined = pick(4);
  const second = other?.list.concat([sink(((other = pick(5)), "-"), 1)]).join();
  const now = cred as Cred | undefined;
  return `${first} ${kept?.join()} ${now?.meJid} ${second} ${other?.meJid}`;
}

function methodDropsTheOtherReference(): string {
  const holder: Cred[] = [make(7)];
  const cred = holder.length > 0 ? holder[0] : undefined;
  const drop = (): number => holder.splice(0).length;
  const out = cred?.list.concat([String(drop())]);
  return `${out?.join()} ${holder.length} ${cred?.name()}`;
}

async function parksInTheBody(): Promise<string> {
  const cred = pick(8);
  const late = async (): Promise<string> => {
    await new Promise<void>((r) => setTimeout(r, 1));
    return "late";
  };
  const out = cred?.list.concat([await late()]);
  return `${out?.join()} ${cred?.meJid}`;
}

const fixed = pick(10);
for (let i = 0; i < 3; i += 1) {
  console.log(inLoop());
  console.log(argumentRewritesTheReceiver());
  console.log(methodDropsTheOtherReference());
  console.log(fixed?.meJid, fixed?.list.join());
}
parksInTheBody().then((s) => console.log(s));
