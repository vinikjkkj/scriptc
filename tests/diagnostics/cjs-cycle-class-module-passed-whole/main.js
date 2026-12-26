'use strict';
const user = require('./user.js');
user.probe('during');
class C {}
exports.C = C;
user.probe('after');
