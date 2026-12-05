import path from '@/common/lib/path'

export const LEGACY_MACRO_DIR = 'macros'
export const PROJECT_MACRO_DIR = 'macro'

/** Resolve one absolute macro folder beneath the XFile home directory.
 *
 * `macroDir` in shared settings is absolute so the Desktop helper can point at
 * the same files. Older installs have no `macroDir`; keep their historical
 * `<rootDir>/macros` location until Home is explicitly saved in Settings.
 */
export const resolveMacroDirectory = (rootDir: string, macroDir?: string): string => {
  const root = String(rootDir || '').trim()
  if (!root) {
    const err: any = new Error('Macro storage needs an XFile home directory.')
    err.code = 'E_MACRO_HOME_MISSING'
    throw err
  }

  const normalizedRoot = path.normalize(root)
  if (!path.isAbsolute(normalizedRoot)) {
    const err: any = new Error(`XFile Home directory must be absolute: ${root}`)
    err.code = 'E_MACRO_HOME_RELATIVE'
    throw err
  }
  const configured = String(macroDir || '').trim()
  const target = configured
    ? path.normalize(path.isAbsolute(configured) ? configured : path.resolve(normalizedRoot, configured))
    : path.normalize(path.join(normalizedRoot, LEGACY_MACRO_DIR))

  const relative = path.relative(normalizedRoot, target)
  const escapesRoot = relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
  if (!relative || escapesRoot) {
    const err: any = new Error(`Macro folder must be a child of the XFile home directory: ${target}`)
    err.code = 'E_MACRO_NOT_CHILD'
    err.path = target
    throw err
  }

  return target
}

export const resolveMacroStorageLocation = (rootDir: string, macroDir?: string): { rootDir: string, baseDir: string, fullPath: string } => {
  const fullPath = resolveMacroDirectory(rootDir, macroDir)
  const baseDir = path.basename(fullPath)
  const storageRoot = path.dirname(fullPath)
  if (!baseDir || baseDir === '.') {
    const err: any = new Error(`Invalid macro folder path: ${fullPath}`)
    err.code = 'E_MACRO_INVALID_PATH'
    err.path = fullPath
    throw err
  }
  return { rootDir: storageRoot, baseDir, fullPath }
}

export const projectMacroDirectory = (rootDir: string): string =>
  resolveMacroDirectory(rootDir, path.join(rootDir, PROJECT_MACRO_DIR))

/** The pre-project-local location: `<rootDir>/macros`. Used as the safe
 * fallback when a configured macroDir can't be resolved (XFile Home moved,
 * folder removed) so a stale path can never take the app down. */
export const legacyMacroStorageLocation = (rootDir: string): { rootDir: string, baseDir: string, fullPath: string } => {
  const fullPath = path.normalize(path.join(String(rootDir || '').trim(), LEGACY_MACRO_DIR))
  return { rootDir: path.dirname(fullPath), baseDir: path.basename(fullPath), fullPath }
}
