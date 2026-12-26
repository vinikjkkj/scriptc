// `new URL(input, base)` where the base is declared `string | URL`: the arm is picked at run time.
/** @param {string|URL} base @param {string} input */
function at(base, input) {
  try {
    console.log(new URL(input, base).href);
  } catch (e) {
    console.log(e.constructor.name, e.message);
  }
}
const u = new URL('ws://example.com/a/b?c=1');
at(u, 'd');
at('http://host/x/y', '/z?q=2');
at('not a url', 'd');
at(u, 'https://other/');
console.log(u.href);
