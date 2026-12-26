const util = require('util');
exports.log = (s) => console.log('log', s);
exports.destroy = util.deprecate(() => {}, 'dep msg');
exports.colors = [6, 2, 3];
exports.inspectOpts = { zz: 1 };
