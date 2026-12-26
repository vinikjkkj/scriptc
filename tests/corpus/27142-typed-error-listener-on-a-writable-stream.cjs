const { Writable } = require('stream');

class Sink extends Writable {
  _write(chunk, encoding, cb) {
    cb(new RangeError('too big'));
  }
}

/**
 * @param {(RangeError|Error)} err
 */
function onError(err) {
  console.log('got', err.message, this === sink);
}

const sink = new Sink();
sink.on('error', onError);
sink.write('x');
