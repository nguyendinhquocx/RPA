import { getBrowserFileSystem } from '@/services/storage/common/filesystem_delegate/delegate'
import { toJSONString } from '@/common/convert_utils'
import { createBrowserMacroPhysicalCore } from '@/services/ai/macro_agent/macro_file_ops'

const BROWSER_MUTATION_LOCK = 'uivision:browser-storage-mutation:v1'

// The Browser standard storage and this exact-path adapter share the same
// non-reentrant lock. The adapter owns the lock around each complete mutation
// and injects it into a dependency-free core so lock/truncate behavior can be
// fault-tested without a browser runtime.
const withBrowserStorageMutation = <T>(action: () => Promise<T>): Promise<T> => {
  const locks = typeof navigator !== 'undefined' && navigator.locks
  if (!locks || typeof locks.request !== 'function') return Promise.reject(new Error('unsupported-lock'))
  return locks.request(BROWSER_MUTATION_LOCK, { mode: 'exclusive' }, action)
}

/**
 * Browser macro Entry.relativePath values are physical paths below /macros.
 * This adapter is intentionally the only place that turns those ids into an
 * absolute filesystem path; StandardStorage.filePath() would append .json to
 * unusual physical names and can target a different file.
 */
export const createBrowserMacroPhysical = (macroStorage: any) => {
  const fs = getBrowserFileSystem()
  const encodeDecoded = (decoded: any): Blob => {
    const encoded = toJSONString({
      ...decoded,
      commands: decoded && decoded.data && decoded.data.commands,
      script: decoded && decoded.data && decoded.data.script
    }, { withStatus: true, ignoreTargetOptions: false })
    return new Blob([encoded])
  }
  return createBrowserMacroPhysicalCore({ fs, macroStorage, encodeDecoded, withMutationLock: withBrowserStorageMutation })
}

export type BrowserMacroPhysical = ReturnType<typeof createBrowserMacroPhysical>
