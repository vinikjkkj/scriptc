interface C { id: string; a?: boolean | undefined; b?: number | undefined }
const yes = JSON.parse("true") as boolean;
const u: boolean | undefined = yes ? undefined : true;
const d: C = { id: "x", a: undefined, ...(yes ? { b: 1 } : {}) };
console.log(Object.keys(d).join(","), "a" in d, JSON.stringify(d));
