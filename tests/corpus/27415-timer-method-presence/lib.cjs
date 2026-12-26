"use strict";
function go() {
    const timer = setTimeout(() => console.log("never"), 1000);
    if (timer.unref && typeof timer.unref === 'function') {
        timer.unref();
    }
    console.log(typeof timer.ref, !!timer.hasRef, timer.hasRef());
}
exports.go = go;
