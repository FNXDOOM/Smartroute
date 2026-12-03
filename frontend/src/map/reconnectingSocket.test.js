import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createReconnectingSocket } from './reconnectingSocket.js'

test('reconnects with bounded backoff, ignores retired sockets and stops on cleanup', () => {
  const sockets = []
  const timers = []
  const received = []
  const disconnected = []
  class FakeSocket {
    constructor(url) { this.url = url; sockets.push(this) }
    close() { this.closed = true }
  }
  const close = createReconnectingSocket('ws://example.test/feed', {
    createSocket: url => new FakeSocket(url),
    setTimer(callback, delay) {
      const timer = { callback, delay, cleared: false }
      timers.push(timer)
      return timer
    },
    clearTimer(timer) { timer.cleared = true },
    onMessage: event => received.push(event.data),
    onDisconnect: () => disconnected.push(true),
    minDelay: 100,
    maxDelay: 250,
  })

  assert.equal(sockets.length, 1)
  sockets[0].onopen()
  sockets[0].onclose()
  assert.equal(timers[0].delay, 100)
  timers.shift().callback()
  assert.equal(sockets.length, 2)

  sockets[0].onmessage({ data: 'retired' })
  sockets[1].onmessage({ data: 'current' })
  assert.deepEqual(received, ['current'])
  sockets[1].onopen()
  sockets[1].onclose()
  assert.equal(timers[0].delay, 100) // A successful open resets the backoff.
  timers.shift().callback()
  assert.equal(sockets.length, 3)

  sockets[2].onclose()
  assert.equal(timers[0].delay, 200)
  close()
  assert.equal(timers[0].cleared, true)
  assert.equal(disconnected.length, 3)
})

test('constructor failures retry and cleanup prevents a scheduled reconnect', () => {
  const timers = []
  let attempts = 0
  let errors = 0
  const close = createReconnectingSocket('ws://example.test/feed', {
    createSocket: () => {
      attempts += 1
      if (attempts === 1) throw new Error('offline')
      return { close() {} }
    },
    setTimer(callback, delay) {
      const timer = { callback, delay, cleared: false }
      timers.push(timer)
      return timer
    },
    clearTimer(timer) { timer.cleared = true },
    onError: () => { errors += 1 },
    minDelay: 25,
  })
  assert.equal(errors, 1)
  assert.equal(timers[0].delay, 25)
  close()
  assert.equal(timers[0].cleared, true)
  timers[0].callback()
  assert.equal(attempts, 1)
})
