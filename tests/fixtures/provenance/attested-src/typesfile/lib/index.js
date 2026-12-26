"use strict";
const raw = () => JSON.parse('{"port":"eighty"}');
exports.make = function make() { return raw(); };
exports.visit = function visit(cb) { cb(raw()); };
exports.good = function good() { return JSON.parse('{"port":80}'); };
