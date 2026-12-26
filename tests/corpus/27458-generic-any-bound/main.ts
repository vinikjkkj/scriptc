// A generic body instantiated with an untyped argument: its `keyof T`, `T & {...}` and mapped result are that untyped
// object; a tuple-typed rest parameter of one element type is that element's array.
function omit<T extends object, K extends [...Array<keyof T>]>(obj: T, ...keys: K): { [K2 in Exclude<keyof T, K[number]>]: T[K2] } {
  const ret = {} as { [K in keyof typeof obj]: (typeof obj)[K] };
  let key: keyof typeof obj;
  for (key in obj) {
    if (!keys.includes(key)) {
      ret[key] = obj[key];
    }
  }
  return ret;
}
const withName = <T extends { host?: string; servername?: string }>(options: T) => {
  if (options.servername === undefined && options.host) {
    return { ...options, servername: options.host };
  }
  return options;
};
function pair(...keys: ["a", "b"]): string { return keys[0] + keys[1]; }
function count<K extends string[]>(...keys: K): number { return keys.length; }

const raw: any = JSON.parse('{"host":"h","port":1,"path":"/p","extra":true}');
console.log(JSON.stringify(omit(raw, "path", "port")));
console.log(JSON.stringify(omit(withName(raw), "path")));
const named: any = JSON.parse('{"servername":"s","port":2}');
console.log(JSON.stringify(withName(named)));
console.log(Object.keys(raw).join(), pair("a", "b"), count("a", "b"), count());
