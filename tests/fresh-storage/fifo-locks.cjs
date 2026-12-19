'use strict'

// Deterministic FIFO model for tests only; not evidence of browser behavior.
function fifoLocks () {
  const states = new Map()
  function pump (s) {
    if (!s.queue.length || s.exclusive) return
    if (s.queue[0].mode === 'exclusive' && s.shared) return
    while (s.queue.length && !s.exclusive) {
      const entry = s.queue[0]
      if (entry.mode === 'exclusive' && s.shared) break
      s.queue.shift()
      if (entry.mode === 'exclusive') s.exclusive = true
      else s.shared++
      const release = () => {
        if (entry.mode === 'exclusive') s.exclusive = false
        else s.shared--
        pump(s)
      }
      Promise.resolve().then(entry.fn).then(
        value => { release(); entry.resolve(value) },
        error => { release(); entry.reject(error) }
      )
      if (entry.mode === 'exclusive') break
    }
  }
  return { request (name, options, fn) {
    const s = states.get(name) || { queue: [], shared: 0, exclusive: false }
    states.set(name, s)
    return new Promise((resolve, reject) => { s.queue.push({ mode: options.mode, fn, resolve, reject }); pump(s) })
  } }
}
module.exports = { fifoLocks }
