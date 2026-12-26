const EventEmitter = require('events');
class S extends EventEmitter {
  constructor(options, callback) {
    super();
    this[options.k] = 1;
    this.on('listening', callback);
    const l = this.emit.bind(this, 'listening');
    l();
  }
}
new S({ k: 'zz' }, () => console.log('ok'));
