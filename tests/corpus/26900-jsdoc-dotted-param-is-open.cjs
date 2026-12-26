// An options parameter described tag by tag (`@param {T} [options.x]`) is still any object: extra keys survive the spread,
// a listed key may hold another type, and a slot initialized with undefined takes a number later.
'use strict';

/**
 * @param {String} name The name
 * @param {Object} [options] The options
 * @param {Number} [options.timeout] A number in the comment, a string at one call
 * @param {Boolean} [options.quiet=false] Flag
 */
function init(name, options) {
  const opts = { retries: 3, ...options, port: undefined, host: undefined };
  opts.port = name.length + 80;
  opts.host = name.toUpperCase();
  console.log(name, opts.retries, opts.timeout, typeof opts.timeout, opts.quiet, opts.port, opts.host);
  console.log(Object.keys(opts).join(','), opts.extra, JSON.stringify(opts));
  return opts;
}

init('a', { timeout: 5, extra: 'kept' });
init('bb', { timeout: 'later', quiet: 1 });
init('ccc');
const out = init('dddd', { retries: null });
out.port = null;
console.log(out.port, out.retries);
