// Buffer.byteLength over a value that is a string or a Buffer only at run time.
/** @param {(String|Buffer)} [data] */
function len(data) { return Buffer.byteLength(data) }
console.log(len('héllo'), len(Buffer.from('abc')));
function opt(m) { const s = m ? 'x' + m : undefined; try { return Buffer.byteLength(s) } catch (e) { return e.code } }
console.log(opt('é'), opt(''));
/** @param {String} [message] */
function h(message) { message = message || 'oo'; return Buffer.byteLength(message, 'utf8') }
console.log(h(), h('abcé'));
