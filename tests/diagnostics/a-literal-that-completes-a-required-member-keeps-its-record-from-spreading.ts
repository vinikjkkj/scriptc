// A literal typed as the whole record that really does leave a required member out: the record's spreads stay refused.
interface Companion { deviceJid: string; keyIndex: number; hosted?: boolean }
const partial = { hosted: true } as Companion;
const full: Companion = { deviceJid: "a", keyIndex: 1 };
const copy: Companion = { ...full };
console.log(Object.keys(partial).join(","), copy.deviceJid);
