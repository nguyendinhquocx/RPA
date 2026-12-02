// Minimal in-app i18n layer for the RPA fork.
//
// Why not chrome.i18n: chrome.i18n.getMessage() resolves against the BROWSER
// locale, so it cannot deliver "Vietnamese regardless of browser language" —
// the requirement for this fork is vi by default with no language toggle.
// This module hard-codes the language at runtime instead; `dicts` is already
// shaped for adding a config-driven language later if one is ever wanted.
//
// t(key, vars?) resolves dot paths ('files.searchPlaceholder') against the
// active dictionary, interpolates ${name} placeholders, and falls back to the
// raw key (with a console.warn) when a key is missing — a missing key must
// degrade to readable text, never a white screen.
import vi from './vi'
// English skeleton, kept for a future language option. NOT part of the
// i18n audit parity check on purpose (an empty skeleton must not fail the
// build); wire it into `dicts` only when a real toggle ships.
// import en from './en'

const dicts = { vi }
// Hard-coded default language for this release — no config, no toggle.
const LANG = 'vi'

const PLACEHOLDER_RE = /\$\{(\w+)\}/g

function lookup (dict, key) {
  return key.split('.').reduce(
    (acc, part) => (acc && typeof acc === 'object' && acc[part] !== undefined ? acc[part] : undefined),
    dict
  )
}

export function t (key, vars) {
  const entry = lookup(dicts[LANG], key)

  if (typeof entry !== 'string') {
    console.warn(`[i18n] missing key: ${key}`)
    return key
  }

  if (!vars) return entry

  return entry.replace(PLACEHOLDER_RE, (match, name) => {
    const value = vars[name]
    return value === undefined ? match : String(value)
  })
}

export default t
