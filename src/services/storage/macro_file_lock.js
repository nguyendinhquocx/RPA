'use strict'

const MACRO_LOCK = 'uivision:rpa:macro-files:v1'
let fallbackTail = Promise.resolve()

function withMacroFileLock(fn) {
  if (typeof fn !== 'function') return Promise.reject(new TypeError('macro file lock requires a function'))
  const locks = typeof navigator !== 'undefined' && navigator.locks
  if (locks && typeof locks.request === 'function') return locks.request(MACRO_LOCK, { mode: 'exclusive' }, fn)
  const run = fallbackTail.then(fn, fn)
  fallbackTail = run.catch(() => {})
  return run
}

module.exports = { MACRO_LOCK, withMacroFileLock }
