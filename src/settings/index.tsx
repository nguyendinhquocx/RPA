import { usageStatisticsDefault } from '@/services/usage/preferences'
// Settings page entry (options.html) — the ONE settings surface for the
// side panel, the IDE window and the background. A normal browser tab with
// its own lightweight store bootstrap: it hydrates config from storage and
// stays in sync via storage.onChanged, so a setting changed here shows up
// live in the panel/IDE and vice versa. It never registers as the panel
// (no I_AM_PANEL), so recording/playback routing is untouched.
import React from 'react'
import { createRoot } from 'react-dom/client'
import { Provider } from 'react-redux'
import { ConfigProvider } from 'antd'
import vi_VN from 'antd/lib/locale/vi_VN'
import 'antd/dist/reset.css'

import { store } from '@/redux'
import storage from '@/common/storage'
import { updateConfig, updateConfigFromStorage } from '@/actions'
import { installGoUivLinkDecorator } from '@/common/uiv_link'
import { getStorageManager, StorageStrategyType } from '@/services/storage'
import { getXFile } from '@/services/xmodules/xfile'
import SettingsApp from './settings_app'
import '@/styles/dark-theme.scss'
import './settings.scss'
import { resolveStorageGate, watchGateChanges, escapeToBrowser } from '@/services/storage/fresh/runtime'

// modules/ocr.ts (Show OCR Overlay test) reaches the store via window
window['store'] = store

installGoUivLinkDecorator()

const applyTheme = (useDarkTheme: boolean) => {
  document.documentElement.setAttribute('data-theme', useDarkTheme ? 'dark' : 'light')
}

const container = document.getElementById('root') as HTMLElement
const root = createRoot(container)

// Gate first: no XFile/config access and no StorageManager creation until
// the storage decision is ready. A blocked gate renders only a recovery
// shell (with the Browser escape when the fault is XFile-specific).
const bootstrapSettings = async () => {
  const gate: any = await resolveStorageGate('document').catch((e: any) => ({ status: 'blocked', reason: e && e.message }))
  if (!gate || gate.status !== 'ready') {
    const canEscape = !!(gate && gate.actions && gate.actions.includes('browser-escape'))
    root.render(
      <div style={{ padding: 24, fontFamily: 'system-ui, sans-serif' }}>
        <h3>Chưa khởi tạo được lưu trữ</h3>
        <p>Lý do: {gate && gate.reason ? gate.reason : 'unresolved'}</p>
        {canEscape ? <button onClick={() => { escapeToBrowser().catch(() => {}).then(() => window.location.reload()) }}>Dùng Browser</button> : null}
      </div>
    )
    watchGateChanges(() => window.location.reload())
    return
  }
  const [storedConfig]: any[] = await Promise.all([
    storage.get('config'),
    gate.mode === StorageStrategyType.XFile
      ? getXFile().initConfigExplicit().catch(() => null).then(() => getXFile().getConfig().catch(() => null))
      : Promise.resolve(null)
  ])
  const config = storedConfig || {}
  config.storageMode = gate.mode
  config.shareUsageStatistics = usageStatisticsDefault(config)
  applyTheme(!!config.useDarkTheme)

  // FIRST call of getStorageManager on this page, and it decides the storage
  // strategy for the whole page: without the explicit mode the singleton
  // defaults to XFile, so Backup/Restore would talk to the FileAccess XModule
  // even for users storing macros in the browser — and hang when it is absent.
  // '|| Browser': on a FRESH profile this page can load before the background
  // has persisted the default config — config.storageMode is undefined for a
  // moment, and the bare singleton default (XFile with no rootDir) made every
  // storage call here throw 'Arguments to path.join must be strings'
  // (measured live: the Restore Demo Macros buttons died silently).
  getStorageManager(config.storageMode || StorageStrategyType.Browser, {
    getConfig: () => (store.getState() as any).config,
    getMaxMacroCount: () => Promise.resolve(Infinity)
  })

  // hydrate WITHOUT writing back: every page persists its FULL config object,
  // so a boot-time write here could clobber keys another page just changed
  store.dispatch(updateConfigFromStorage(config))

  // OPEN-ISSUES 38: with the Desktop Automation module up, the shared files
  // in the home folder win over this copy when they are newer
  import('@/services/xmodules2/routing').then(r => r.probeXModules2()).then(active => {
    if (!active) return
    return import('@/services/shared_settings').then(s => s.pullSharedSettings((store.getState() as any).config, (patch: any) => store.dispatch(updateConfig(patch))))
  }).catch(() => {})

  // Live sync from other pages. Refresh the per-page XFile cache before a
  // shared macroDir/mode change reaches components that resolve storage paths.
  let configSyncQueue = Promise.resolve()
  storage.addListener((changes: any[]) => {
    const change = (changes || []).find(c => c.key === 'config')
    if (!change || !change.newValue) return

    configSyncQueue = configSyncQueue.then(() => {
      const oldConfig: any = change.oldValue || {}
      const newMode = change.newValue.storageMode
      const manager = getStorageManager()
      const currentType = manager.getCurrentStrategyType()
      const modeChanged = !!newMode && newMode !== oldConfig.storageMode && newMode !== currentType
      const nonceChanged = !!change.newValue.storageReloadNonce && change.newValue.storageReloadNonce !== oldConfig.storageReloadNonce
      const macroDirChanged = change.newValue.macroDir !== oldConfig.macroDir
      const needsXFileRefresh = (modeChanged && newMode === StorageStrategyType.XFile) ||
        (currentType === StorageStrategyType.XFile && (nonceChanged || macroDirChanged))
      const refresh = needsXFileRefresh ? getXFile().getConfig() : Promise.resolve()

      return refresh.then(() => {
        const current: any = (store.getState() as any).config || {}
        const changedConfig = Object.keys(change.newValue).reduce((acc: any, key: string) => {
          const newVal = change.newValue[key]
          const curVal = current[key]
          const changed = typeof newVal === 'object' && newVal !== null
            ? JSON.stringify(newVal) !== JSON.stringify(curVal)
            : newVal !== curVal
          if (changed) acc[key] = newVal
          return acc
        }, {})

        if (Object.keys(changedConfig).length) {
          store.dispatch(updateConfigFromStorage(changedConfig))
          if ('useDarkTheme' in changedConfig) applyTheme(!!changedConfig.useDarkTheme)
        }
        if (modeChanged) {
          try { manager.setCurrentStrategyType(newMode) } catch (e) { /* mode not usable here */ }
        }
      })
    }).catch(e => console.warn('config sync failed', e))
  })

  document.title = 'RPA Settings'

  root.render(
    <ConfigProvider
      locale={vi_VN}
      theme={{
        token: {
          borderRadius: 8,
          // calm primary — same near-black token as the side panel
          // (sidepanel-theme.scss); antd derives hover/active shades from it
          colorPrimary: '#1a1a1a',
          // antd derives controlItemBgActive (= Select selected-option bg)
          // from colorPrimary: with a near-black seed it computes
          // rgb(89,89,89) — near-black options in LIGHT mode. Neutral grey.
          controlItemBgActive: '#f0f0f0',
          controlItemBgActiveHover: '#e8e8e8',
          controlItemBgSelected: '#f0f0f0'
        }
      }}
    >
      <Provider store={store}>
        <SettingsApp />
      </Provider>
    </ConfigProvider>
  )
}

bootstrapSettings()
