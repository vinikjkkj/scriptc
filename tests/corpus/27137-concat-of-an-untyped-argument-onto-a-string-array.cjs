/** @param {Object} extensions */
function format(extensions) {
  return Object.keys(extensions)
    .map((extension) => {
      const params = extensions[extension];
      return [extension]
        .concat(
          Object.keys(params).map((k) => {
            const v = params[k];
            return `${k}=${v}`;
          })
        )
        .join('; ');
    })
    .join(', ');
}
console.log(format({ 'permessage-deflate': { client_max_window_bits: 15 } }));
