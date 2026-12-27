// Elements that came from JSON.parse.
type Full = { id: string; n: number };
const src: Full[] = JSON.parse('[{"id":"a","n":1,"more":true}]');
const dst: { id: string }[] = src;
dst[0]!.id = "z";
console.log(src[0]!.id, dst[0]!.id, JSON.stringify(dst), JSON.stringify(src));
