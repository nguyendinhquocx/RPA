// "Hard-drive mode recommended" — shown where it matters: the Desktop App
// tab (the app can only see macro FILES) and the XModules tab (the host is
// installed, so hard-drive mode is available). One click switches, the
// same flow as Settings > General's selector.
import React from 'react'
import { Alert, Button, Modal, message } from 'antd'
import { t } from '@/i18n'
import { getStorageManager, StorageStrategyType, StorageTarget, requestCrossPageForceReload } from '@/services/storage'
import { hostConnectDiagnosisOf } from '@/services/xmodules2/native'

// The native host could not be reached: show WHY and what to do (the
// browser's reason classified by diagnoseHostConnectError) in a dialog —
// a 6-second toast saying "not installed" is what sent users reinstalling
// a working install (OPEN-ISSUES 67).
function showHostError (what: string, e: any) {
  const diag = hostConnectDiagnosisOf(e)
  if (!diag) {
    message.error(`${what}: ${e && e.message ? e.message : e}`, 8)
    return
  }
  Modal.error({
    title: t('settings.hdd.errorTitle', { what, title: diag.title }),
    width: 640,
    content: <div style={{ whiteSpace: 'pre-wrap' }}>{diag.detail}</div>
  })
}

interface Props {
  config: { [key: string]: any }
  updateConfig: (config: { [key: string]: any }) => void
  reason: string
}

export default class HardDriveHint extends React.Component<Props, { busy: boolean; copying: boolean }> {
  state = { busy: false, copying: false }

  // Copy EVERY macro from browser storage into the hard-drive macro folder,
  // folders included. Existing files are listed and only overwritten after
  // an explicit OK — the folder may hold the user's own edited copies.
  copyToDisk = () => {
    const man = getStorageManager()
    const pathLib = man.getMacroStorage().getPathLib()
    this.setState({ copying: true })
    man.isStrategyTypeAvailable(StorageStrategyType.XFile)
      .then((ok: boolean) => {
        if (!ok) throw new Error(t('settings.hdd.errNoStorage'))
        const src = man.getStorageForTarget(StorageTarget.Macro, StorageStrategyType.Browser)
        const dst = man.getStorageForTarget(StorageTarget.Macro, StorageStrategyType.XFile)
        return src.readR('/', 'Text').then((items: Array<{ filePath: string; content: any }>) => {
          const macros = items.filter(i => i && i.content).map(i => ({ rel: src.relativePath(i.filePath), content: i.content }))
          if (!macros.length) throw new Error(t('settings.hdd.errNoMacros'))
          return Promise.all(macros.map(m => dst.fileExists(m.rel).catch(() => false))).then((exists: boolean[]) => {
            const clashes = macros.filter((_, i) => exists[i]).map(m => m.rel)
            const write = () => macros.reduce((p: Promise<any>, m) => p.then(() => {
              const dir = pathLib.dirname(m.rel)
              const copy = { ...m.content }
              delete copy.status
              const ensure = dir && dir !== '.' && dir !== '/' ? dst.ensureDirectory(dir) : Promise.resolve()
              return ensure.then(() => dst.write(m.rel, copy))
            }), Promise.resolve()).then(() => {
              message.success(t('settings.hdd.copied', { count: macros.length }), 5)
              try { requestCrossPageForceReload() } catch (e) { /* tree refresh is cosmetic */ }
            })
            if (!clashes.length) return write()
            return new Promise<void>((resolve) => {
              Modal.confirm({
                title: t('settings.hdd.overwriteTitle', { count: clashes.length }),
                content: (
                  <div>
                    <p>{t('settings.hdd.overwriteBody')}</p>
                    <pre style={{ maxHeight: 200, overflow: 'auto', fontSize: 12 }}>{clashes.slice(0, 40).join('\n')}{clashes.length > 40 ? '\n' + t('settings.hdd.overwriteMore', { count: clashes.length - 40 }) : ''}</pre>
                    <p>{t('settings.hdd.addedClean', { count: macros.length - clashes.length })}</p>
                  </div>
                ),
                okText: t('settings.hdd.overwriteOk'),
                okType: 'danger',
                cancelText: t('common.cancel'),
                onOk: () => write().then(resolve, resolve),
                onCancel: () => resolve()
              })
            })
          })
        })
      })
      .catch((e: Error) => showHostError(t('settings.hdd.copyFailed'), e))
      .then(() => this.setState({ copying: false }))
  }

  switchNow = () => {
    const man = getStorageManager()
    this.setState({ busy: true })
    man.isStrategyTypeAvailable(StorageStrategyType.XFile)
      .then((ok: boolean) => {
        if (!ok) throw new Error(t('settings.hdd.errNoStorageShort'))
        this.props.updateConfig({ storageMode: StorageStrategyType.XFile })
        return man.setCurrentStrategyType(StorageStrategyType.XFile)
      })
      .then(() => {
        message.success(t('settings.hdd.switched'), 4)
        Modal.info({
          title: t('settings.hdd.onTitle'),
          content: (
            <div>
              <p>{t('settings.hdd.onBody1')}<b>{t('settings.hdd.onBody1B')}</b>{t('settings.hdd.onBody2')}</p>
              <p>{t('settings.hdd.onBody3')}<b>{t('settings.hdd.onBody3B')}</b>{t('settings.hdd.onBody4')}<b>{t('settings.hdd.onBody4B')}</b>{t('settings.hdd.onBody5')}</p>
            </div>
          )
        })
      })
      .catch((e: Error) => showHostError(t('settings.hdd.switchFailed'), e))
      .then(() => this.setState({ busy: false }))
  }

  render () {
    const { config, reason } = this.props
    if (config.storageMode === StorageStrategyType.XFile) return null
    return (
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12, maxWidth: 760 }}
        message={t('settings.hdd.recommended')}
        description={
          <div>
            <div>{reason}{t('settings.hdd.currentBrowser')}</div>
            <Button size="small" type="primary" style={{ marginTop: 8 }} loading={this.state.busy} onClick={this.switchNow}>{t('settings.hdd.switchNow')}</Button>
            <Button size="small" style={{ marginTop: 8, marginLeft: 8 }} loading={this.state.copying} onClick={this.copyToDisk}>{t('settings.hdd.copyNow')}</Button>
            <div className="settings-muted" style={{ marginTop: 6 }}>{t('settings.hdd.copyNote')}</div>
          </div>
        }
      />
    )
  }
}
