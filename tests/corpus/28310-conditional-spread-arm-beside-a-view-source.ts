// Corpus 28310: a conditional spread's arm is a partial object - beside a spread of a record read from parsed data it
// completes no member of the record, so that record still spreads.
interface Companion { readonly deviceJid: string; readonly keyIndex: number; readonly added: number; readonly hosted?: boolean; readonly platformType?: number }
interface Epoch { readonly rawId: number; readonly companions: readonly Companion[] }
let state: Epoch = { rawId: 1, companions: [] };
async function commit(next: (current: Epoch) => Epoch): Promise<void> {
  await null;
  state = next(state);
}
const read = JSON.parse('{"deviceJid":"","keyIndex":2,"added":3}') as Companion;
async function link(deviceJid: string, hosted: boolean): Promise<void> {
  const record: Companion = read;
  await commit((current) => ({
    ...current,
    companions: [
      ...current.companions,
      { ...record, deviceJid, ...(hosted ? { hosted: true, platformType: 9 } : {}) },
    ],
  }));
  await commit((current) => ({
    ...current,
    companions: [
      ...current.companions,
      { ...record, deviceJid, ...(hosted ? { keyIndex: 40 } : { added: 50 }) },
      { ...record, ...(hosted ? {} : { hosted: false }) },
      { ...record, ...(hosted ? { platformType: undefined } : { hosted: undefined, deviceJid: "d" }) },
    ],
  }));
}
function show(tag: string, c: Companion): void {
  console.log(tag, Object.keys(c).join(","), JSON.stringify(c), "hosted" in c, "platformType" in c);
}
async function main(): Promise<void> {
  await link("a", false);
  await link("b", true);
  state.companions.forEach((c, i) => show(String(i), c));
  const again: Companion[] = state.companions.map((c) => ({ ...c, keyIndex: c.keyIndex + 1 }));
  again.forEach((c, i) => show("again" + i, c));
}
void main();
