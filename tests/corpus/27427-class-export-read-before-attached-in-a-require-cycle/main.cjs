'use strict';
// Exports of a class module in a require cycle, read from inside functions before their statements ran and after.
const d = require('./dep.cjs');
const u = require('./user.cjs');
u.probe('end');
