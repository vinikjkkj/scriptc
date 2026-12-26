function format(x) { return Object.keys(x).join(', '); }
function parse(s) { if (s === '!') throw new SyntaxError('bad ' + s); return s.split(',').length; }
module.exports = { format, parse };
