export const createRing = <Key, Value>(options: { max: number }) => {
  const keys: (Key | undefined)[] = new Array(options.max).fill(undefined);
  const values: (Value | undefined)[] = new Array(options.max).fill(undefined);
  let next = 0;
  return {
    set(key: Key, value: Value): void {
      keys[next] = key;
      values[next] = value;
      next = (next + 1) % options.max;
    },
    get(key: Key): Value | undefined {
      for (let at = 0; at < keys.length; at++) if (keys[at] === key) return values[at];
      return undefined;
    },
    slots: (): number => keys.length + values.length,
  };
};
