interface Companion { deviceJid?: string; readonly hosted?: boolean; readonly platformType?: number }
const read = JSON.parse(`{"deviceJid":"x"}`) as Companion;
const yes = JSON.parse("true") as boolean;
const d: Companion = [{ ...read, ...(yes ? { hosted: undefined } : {}) }][0]!;
console.log(Object.keys(d).join(","), "hosted" in d);
