'use strict';
// `b.f?.()` on an export of a require cycle: undefined before the exporter attaches it, without evaluating the arguments.
const d = require('./dep.cjs');
const u = require('./user.cjs');
u.probe('end');
