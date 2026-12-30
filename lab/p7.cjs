Object.defineProperty(Buffer, "byteLength", { value: () => 1, configurable: true, writable: true });
console.log(Buffer.byteLength("ab", "utf8"));
