import storage from '../../common/storage'
import { patchConfigKey } from '../storage/fresh/runtime'

export enum XModuleTypes {
  XFile    = 'xFile',
  XLocal    = 'xLocal',
  XUserIO  = 'xClick',
  XDesktop = 'xDesktop',
  XScreenCapture = 'xScreenCapture'
}

export type VersionInfo = {
  installed: boolean;
  version?: string;
}

export interface IXModule {
  getVersion: () => Promise<VersionInfo>;
  sanityCheck: () => Promise<boolean>;
  setConfig: (config: Record<string, any>) => Promise<boolean>;
  getConfig: () => Promise<Record<string, any>>;
  getCachedConfig: () => Record<string, any>;
}

export interface IXModuleInternal {
  getName: () => string;
  getAPI: () => IXModuleBasicAPI;
  initConfig: () => Promise<any>;
}

export interface IXModuleBasicAPI {
  reconnect: () => Promise<IXModuleBasicAPI>;
  getVersion: () => Promise<string>;
}

export abstract class XModule<T extends IXModuleBasicAPI> implements IXModule, IXModuleInternal {
  protected cachedConfig: Record<string, any> = {}

  abstract getName (): string
  abstract getAPI (): T
  abstract sanityCheck (): Promise<boolean>
  abstract initConfig (): Promise<any>

  constructor () {
    // No initConfig side effect at construction: creating the default home
    // and writing xmodule config must wait until explicitly requested
    // after the storage gate has decided. getConfig() is read-only.
  }

  // Explicit post-gate initialization (bootstrap calls this only when the
  // decided mode actually needs the module).
  initConfigExplicit (): Promise<any> {
    return this.initConfig()
  }

  getVersion (): Promise<VersionInfo> {
    return this.getAPI()
    .reconnect()
    .catch(e => {
      throw new Error(`${this.getName()} is not installed yet`)
    })
    .then(api => {
      return api.getVersion()
      .then(version => ({
        version,
        installed: true
      }))
    })
    .catch(e => ({
      installed: false
    }))
  }

  setConfig (config: Record<string, any>): Promise<boolean> {
    // Persist through the shared config store (origin patch under the
    // config lock, after the storage gate). The cache is published only
    // after the write succeeds — never optimistically.
    return patchConfigKey(this.getStoreKey(), config, { waitForGate: false })
    .then((nextConfig: Record<string, any>) => {
      this.cachedConfig = nextConfig
      return true
    })
  }

  getConfig (): Promise<Record<string, any>> {
    return storage.get(this.getStoreKey())
    .then(data => {
      this.cachedConfig =  data || {}
      return this.cachedConfig
    })
  }

  getCachedConfig (): Record<string, any> {
    return this.cachedConfig
  }

  protected getStoreKey (): string {
    return this.getName().toLowerCase()
  }
}
