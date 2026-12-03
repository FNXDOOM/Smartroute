export function createReconnectingSocket(url, {
  createSocket = endpoint => new WebSocket(endpoint),
  setTimer = (callback, delay) => setTimeout(callback, delay),
  clearTimer = timer => clearTimeout(timer),
  onOpen = () => {},
  onMessage = () => {},
  onError = () => {},
  onDisconnect = () => {},
  minDelay = 1000,
  maxDelay = 30_000,
} = {}) {
  let socket = null
  let timer = null
  let delay = minDelay
  let closed = false

  const schedule = () => {
    if (closed || timer != null) return
    const nextDelay = delay
    delay = Math.min(maxDelay, delay * 2)
    timer = setTimer(() => {
      timer = null
      connect()
    }, nextDelay)
  }

  const connect = () => {
    if (closed) return
    let candidate
    try {
      candidate = createSocket(url)
    } catch (error) {
      onError(error)
      schedule()
      return
    }

    socket = candidate
    const isCurrent = () => !closed && socket === candidate
    candidate.onopen = event => {
      if (!isCurrent()) return
      delay = minDelay
      onOpen(event)
    }
    candidate.onmessage = event => {
      if (isCurrent()) onMessage(event)
    }
    candidate.onerror = event => {
      if (!isCurrent()) return
      onError(event)
      candidate.close()
    }
    candidate.onclose = event => {
      if (!isCurrent()) return
      socket = null
      onDisconnect(event)
      schedule()
    }
  }

  connect()
  return () => {
    if (closed) return
    closed = true
    if (timer != null) clearTimer(timer)
    timer = null
    const active = socket
    socket = null
    if (active) {
      active.onopen = null
      active.onmessage = null
      active.onerror = null
      active.onclose = null
      active.close()
    }
  }
}
