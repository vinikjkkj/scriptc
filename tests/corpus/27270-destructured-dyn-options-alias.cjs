// `const { options } = this` over an object filled after `this.options = {}` is the same object, not an empty copy.
function defaults(target, source) {
  for (const key in source) {
    if (target[key] === undefined) target[key] = source[key]
  }
  return target
}

function asCallback(promise, callback) {
  promise.then((value) => callback(null, value), (error) => callback(error))
}

function fakeStream() {
  return {
    connecting: true,
    listeners: [],
    setNoDelay(on) {
      console.log('setNoDelay', on)
    },
    setKeepAlive(on, delay) {
      console.log('setKeepAlive', on, delay)
    },
    once(event, listener) {
      console.log('once', event)
      this.listeners.push(listener)
    },
  }
}

class Client {
  constructor(user) {
    this.options = {}
    defaults(this.options, user)
    defaults(this.options, { noDelay: true, keepAlive: 0, db: 0, password: null })
  }

  connect(done) {
    const { options } = this
    console.log('direct', options.noDelay, options.keepAlive, options.db, options.password)
    const pending = new Promise((resolve) => process.nextTick(() => resolve(fakeStream())))
    asCallback(pending, function (err, stream) {
      if (options.noDelay) {
        stream.setNoDelay(true)
      }
      if (typeof options.keepAlive === 'number') {
        if (stream.connecting) {
          stream.once('connect', () => {
            stream.setKeepAlive(true, options.keepAlive)
          })
        }
      }
      console.log('auth', options.password, 'select', options.db, 'tls', options.tls ? 'yes' : 'no')
      for (const listener of stream.listeners) listener()
      done()
    })
  }

  alias() {
    const { options } = this
    options.db = 7
    this.options.password = 'later'
    console.log('alias', this.options.db, options.password)
  }

  reassignable() {
    let { options } = this
    console.log('let', options.db, options.password)
  }
}

const client = new Client({ password: 'secret', db: 3 })
client.connect(() => {
  client.alias()
  client.reassignable()
})
