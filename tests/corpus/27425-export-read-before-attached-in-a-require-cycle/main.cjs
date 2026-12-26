'use strict';
// Members of a module in a require cycle, read before their export statements ran and after: functions, constants, an object, default, closures.
require('./a.cjs');
require('./b.cjs').probe();
