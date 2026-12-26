"use strict";
class Client {
    /**
     * @param host { String } The host
     * @param callback { Function } An optional callback function.
     */
    static connect(host, callback) {
        const line = `connect ${host}`;
        if (typeof callback === 'function') callback(line);
        return line;
    }
}
function go() {
    console.log(Client.connect("a"));
    console.log(Client.connect("b", (s) => console.log("got " + s)));
}
exports.go = go;
