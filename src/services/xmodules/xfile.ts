import { XModule, XModuleTypes } from './common'
import { getNativeFileSystemAPI, SpecialFolder, NativeFileAPI } from '../filesystem'
import { singletonGetter } from '../../common/ts_utils'
import path from '../../common/lib/path'
import { diagnoseHostConnectError, currentOsKey, HostConnectError } from '../xmodules2/native'
import { validateMacroTarget, changeStorageMode, PREFERRED_HOME_CANDIDATE } from '../storage/fresh/runtime'
import storage from '../../common/storage'

export class XFile extends XModule<NativeFileAPI> {
  getName (): string {
    return XModuleTypes.XFile
  }

  getAPI (): NativeFileAPI {
    return getNativeFileSystemAPI()
  }

  initConfig () {
    return this.getConfig()
    .then(config => {
      if (!config.rootDir) {
        const fsAPI = getNativeFileSystemAPI()

        return fsAPI.getSpecialFolderPath({ folder: SpecialFolder.UserDesktop })
        .then(async profilePath => {
          // Preferred repo home wins only when it already exists on this
          // machine (see fresh/runtime); foreign installs keep Desktop.
          const preferredExists = await fsAPI.directoryExists({ path: PREFERRED_HOME_CANDIDATE }).catch(() => false)
          const kantuDir = preferredExists ? PREFERRED_HOME_CANDIDATE : path.join(profilePath, 'uivision')

          return fsAPI.ensureDir({ path: kantuDir })
          .then(async done => {
            // Persisting rootDir is a destination change: route it through
            // the journal transaction (config-store rejects direct rootDir
            // patches). The current mode is preserved — init only supplies
            // the missing default root, never switches storage mode.
            const storedConfig: any = await storage.get('config').catch(() => null)
            const currentMode = (storedConfig && storedConfig.storageMode) || 'browser'
            await changeStorageMode(currentMode, { rootDir: done ? kantuDir : profilePath })
            return this.getConfig()
          })
        })
        .catch(e => {
          // Ignore host not found error, `initConfig` is supposed to be called on start
          // But we can't guarantee that native fs module is already installed
          if (!/Specified native messaging host not found/.test(e)) {
            throw e
          }
        })
      }
    })
  }

  sanityCheck (simple?: boolean, options?: { macroDir?: string }): Promise<boolean> {
    return Promise.all([
      this.getConfig(),
      this.getAPI().getVersion()
        .then(
          () => this.getAPI(),
          () => this.getAPI().reconnect()
        )
        .catch(e => {
          // Keep the browser's own reason (chrome.runtime.lastError, e.g.
          // "Specified native messaging host not found."): the callers turn
          // it into advice with diagnoseHostConnectError. A bare "not
          // installed" sent users reinstalling for nothing when the host
          // WAS installed but unreadable (OPEN-ISSUES 67).
          const raw = String((e && e.message) || e || '')
          const diag = diagnoseHostConnectError(raw, currentOsKey())
          const err = new Error(`Desktop Automation host not reachable — ${diag.title}. Browser reports: "${raw}"`) as HostConnectError
          err.connectError = raw
          err.diagnosis = diag
          throw err
        })
    ])
    .then(([config, api]) => {
      if (simple) {
        return true
      }

      if (!config.rootDir) {
        throw new Error('rootDir is not set')
      }

      const checkDirectoryExists = () => {
        return api.directoryExists({ path: config.rootDir })
        .then((existed: boolean) => {
          if (!existed) throw new Error(`Directory '${config.rootDir}' doesn't exist`)
          return true
        })
      }

      const checkDirectoryWritable = () => validateMacroTarget(config.rootDir, options?.macroDir)
        .then(() => true)
        .catch((e: Error) => {
          throw new Error(`Directory '${config.rootDir}' is not writable: ${e && e.message ? e.message : e}`)
        })

      return checkDirectoryExists()
      .then(checkDirectoryWritable)
    })
  }

}

export const getXFile = singletonGetter(() => {
  return new XFile()
})
