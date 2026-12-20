'use strict'

const CONTROL = /[\x00-\x1f]/
const FORBIDDEN = /[<>"|?*]/
const RESERVED = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i

function pathError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function validateRawRelative(raw, options) {
  const opts = options || {}
  if (typeof raw !== 'string' || !raw.length || raw.length > (opts.maxLength || 400)) {
    throw pathError('invalid-path', 'Path must be a non-empty string within the length limit.')
  }
  if (/^[\\/]/.test(raw) || /^[A-Za-z]:/.test(raw) || raw.includes(':')) {
    throw pathError('invalid-path', 'Absolute, drive-qualified, UNC, and colon-containing paths are not allowed.')
  }
  if (CONTROL.test(raw)) throw pathError('invalid-path', 'Control characters are not allowed in paths.')

  const canonical = raw.replace(/\\/g, '/')
  const segments = canonical.split('/')
  if (segments.some((part) => !part || part === '.' || part === '..')) {
    throw pathError('invalid-path', 'Empty, dot, and parent path segments are not allowed.')
  }
  for (const segment of segments) {
    if (segment.length > 120) throw pathError('invalid-path', 'Path segments may not exceed 120 characters.')
    if (/[. ]$/.test(segment)) throw pathError('invalid-path', 'Path segments may not end in a dot or space.')
    if (RESERVED.test(segment)) throw pathError('invalid-path', `Windows reserved name is not allowed: ${segment}`)
    if (FORBIDDEN.test(segment)) throw pathError('invalid-path', 'Path contains a forbidden filename character.')
  }
  if (!opts.allowAnyExtension && !opts.allowFolder) {
    const final = segments[segments.length - 1]
    if (/\.[^.]+$/.test(final) && !/\.js$/i.test(final)) {
      throw pathError('invalid-path', 'Macro files may be classic names without an extension or JavaScript files ending in .js.')
    }
  }
  return { path: segments.join('/'), segments }
}

function validateLogicalPath(raw, options) {
  const opts = options || {}
  const result = validateRawRelative(raw, { allowFolder: !!opts.allowFolder })
  return result
}

function validateStorageId(raw) {
  return validateRawRelative(raw, { allowAnyExtension: true })
}

function validateMacroName(name) {
  if (typeof name !== 'string') throw pathError('invalid-name', 'Macro name must be a string.')
  let value = name.replace(/\.js$/i, '')
  if (!value || value.length > 120 || value !== value.trim()) {
    throw pathError('invalid-name', 'Macro name must be non-empty and at most 120 characters.')
  }
  if (/[\/\\]/.test(value)) throw pathError('invalid-name', 'Macro name must not contain a folder path.')
  if (/[. ]$/.test(value) || RESERVED.test(value) || FORBIDDEN.test(value) || CONTROL.test(value) || value.includes(':')) {
    throw pathError('invalid-name', `Invalid macro name: ${name}`)
  }
  if (/\.[^.]+$/.test(value)) throw pathError('invalid-name', 'Macro names may only use the optional .js extension.')
  return value
}

function joinWithinRoot(root, relative, sep) {
  const separator = sep || (String(root).includes('\\') ? '\\' : '/')
  const safe = validateStorageId(relative).path.replace(/\//g, separator)
  const normalizedRoot = String(root || '').replace(/[\\/]+$/, '')
  if (!normalizedRoot) throw pathError('invalid-root', 'A root directory is required.')
  const result = normalizedRoot + separator + safe
  const rootPrefix = normalizedRoot + separator
  const compare = separator === '\\' ? (s) => s.toLowerCase() : (s) => s
  if (!compare(result).startsWith(compare(rootPrefix))) {
    throw pathError('path-escape', 'Path escapes the storage root.')
  }
  return result
}

function stableStringify(value) {
  const seen = new Set()
  const normalize = (item) => {
    if (item === null || typeof item !== 'object') return item
    if (seen.has(item)) throw new TypeError('Cannot stable-stringify a cyclic value.')
    seen.add(item)
    let out
    if (Array.isArray(item)) out = item.map(normalize)
    else {
      out = {}
      Object.keys(item).sort().forEach((key) => {
        if (item[key] !== undefined) out[key] = normalize(item[key])
      })
    }
    seen.delete(item)
    return out
  }
  return JSON.stringify(normalize(value))
}

function normalizeMacroPath(value, options) {
  const opts = options || {}
  const normalized = String(value || '').replace(/\\/g, '/')
  return opts.caseSensitive === false ? normalized.toLowerCase() : normalized
}

module.exports = {
  validateLogicalPath,
  validateStorageId,
  validateMacroName,
  joinWithinRoot,
  stableStringify,
  normalizeMacroPath
}
