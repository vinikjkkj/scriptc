interface Companion { deviceJid?: string; readonly hosted?: boolean; readonly platformType?: number }
const read: Companion = { deviceJid: "x" };
const yes = JSON.parse("true") as boolean;
const d: Companion = { ...read, hosted: undefined, ...(yes ? { platformType: 1 } : {}) };
console.log(Object.keys(d).join(","), "hosted" in d);
