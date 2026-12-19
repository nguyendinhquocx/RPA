// Settings > Desktop Automation > Settings (App) — Ui.Vision for Desktop, the helper app (Rust): a
// native program that runs JS macros against the DESKTOP without a browser
// tab, driven by MCP or this extension. Everything about it lives on this
// one tab so the web-automation majority never meets it: connection,
// status, the settings we push to it, and a test run with live logs.
import React from 'react'
import { connect } from 'react-redux'
import { bindActionCreators, Dispatch } from 'redux'
import { Button, message } from 'antd'

import * as actions from '@/actions'
import { State } from '@/reducers/state'
import { getXFile } from '@/services/xmodules/xfile'
import { DesktopAppLog, DesktopAppStatus, connectDesktopApp, desktopAppPort, getDesktopAppClient } from '@/services/desktop_app'
import { getXModule2API } from '@/services/xmodules2/native'
import HardDriveHint from './hard_drive_hint'
import { t } from '@/i18n'
import { isMac } from '@/common/ts_utils'
import { pullSharedSettings, SyncResult } from '@/services/shared_settings'
import { legacyMacroStorageLocation, resolveMacroDirectory } from '@/services/storage/macro_path'
import { probeXModules2 } from '@/services/xmodules2/routing'

interface Props {
  config: { [key: string]: any }
  updateConfig: (config: { [key: string]: any }) => void
}

interface OwnState {
  connecting: boolean
  connectMsg: { ok: boolean; text: string } | null
  status: DesktopAppStatus | null
  xfileRootDir: string
  macros: string[]
  logs: DesktopAppLog[]
  testRunning: boolean
  // OPEN-ISSUES 38: last reconciliation with <home>/settings.json + keys.json
  sync: SyncResult | null
  syncing: boolean
}

export const TEST_SCRIPT = `// Desktop app self-test (runs INSIDE the app, no browser involved)
uiv.log('self-test: OS=' + uiv.getVar('!OS'));
var t0 = Date.now();
var m = uiv.findColors('#535353', { scope: 'desktop', area: { x: 100, y: 150, width: 800, height: 300 }, tolerance: 40, timeout: 0, required: false });
uiv.log('findColors on an 800x300 area: ' + m.length + ' regions in ' + Math.round(Date.now() - t0) + ' ms');
uiv.desktop.mouse.move(300, 300);
uiv.sleep(300);
uiv.log('self-test done', 'green');`

class DesktopAppTab extends React.Component<Props, OwnState> {
  state: OwnState = {
    connecting: false,
    connectMsg: null,
    status: null,
    xfileRootDir: '',
    macros: [],
    logs: [],
    testRunning: false,
    sync: null,
    syncing: false
  }
  private off: (() => void) | null = null

  componentDidMount () {
    getXFile().getConfig().then((config: any) => {
      this.setState({ xfileRootDir: (config && config.rootDir) || '' })
    }).catch(() => {})
    this.syncSharedFiles()
    const client = getDesktopAppClient()
    this.off = client.on((msg) => {
      if (msg.type === 'status') this.onStatus(msg)
      if (msg.type === 'disconnected') this.setState({ status: null })
      if (msg.type === 'macros') this.setState({ macros: msg.names || [] })
    })
    client.autoReconnect = true
    if (client.connected && client.status) this.onStatus(client.status)
    else this.connect()
  }

  componentWillUnmount () {
    if (this.off) this.off()
  }

  // reconcile config with the shared files (file wins when newer) and show the result
  syncSharedFiles = (explicit: boolean = false) => {
    this.setState({ syncing: true })
    probeXModules2().then(active => {
      if (!active) return { direction: 'none', changed: [], errors: ['Desktop Automation module not connected'], paths: null } as SyncResult
      return pullSharedSettings(this.props.config, this.props.updateConfig, { explicit })
    }).then(sync => this.setState({ sync, syncing: false })).catch(e => this.setState({ syncing: false, sync: { direction: 'none', changed: [], errors: [String(e && e.message || e)], paths: null } }))
  }

  // the app listens on the MCP bridge port + 1 (Settings > AI); no field of its own
  port = () => desktopAppPort(this.props.config)

  // The exact directory shown here is the same resolver used by XFile storage
  // and the Desktop helper's path comparison. When the configured macroDir
  // can't be resolved, show the legacy folder the factory actually falls
  // back to — an empty field would hide the mismatch from the user.
  homeMacroDir = () => {
    const root = this.state.xfileRootDir
    if (!root) return ''
    try {
      return resolveMacroDirectory(root, this.props.config.macroDir)
    } catch (e) {
      try { return legacyMacroStorageLocation(root).fullPath } catch (e2) { return '' }
    }
  }

  onStatus = (st: DesktopAppStatus) => { this.setState({ status: st }) }

  // Connect; when the app is not running, ask the native host to start it
  // (the app IS the host when installed as one: launch_app) and keep trying
  // for a while — a cold start takes several seconds.
  connect = (attempt = 0) => {
    const total = 12 // x 2s
    this.setState({ connecting: true, connectMsg: attempt ? { ok: false, text: t('settings.desktopApp.startingSecs', { secs: attempt * 2 }) } : null })
    connectDesktopApp(this.port(), '').then((r) => {
      if (r.ok) {
        this.setState({ connecting: false, connectMsg: r })
        getDesktopAppClient().listMacros().then(m => this.setState({ macros: m.names })).catch(() => {})
        return
      }
      if (attempt === 0) {
        return this.launchApp().then((ok) => {
          if (!ok) { this.setState({ connecting: false }); return }
          return new Promise(resolve => setTimeout(resolve, 2000)).then(() => this.connect(1))
        })
      }
      if (attempt < total) {
        return new Promise(resolve => setTimeout(resolve, 2000)).then(() => this.connect(attempt + 1))
      }
      this.setState({ connecting: false, connectMsg: { ok: false, text: t('settings.desktopApp.noAnswer', { port: this.port(), secs: total * 2 }) } })
    })
  }

  // Start the app through the native host (launch_app). Resolves true when
  // the host accepted; sets a clear message when this install has no app.
  launchApp = (): Promise<boolean> => {
    this.setState({ connectMsg: { ok: false, text: t('settings.desktopApp.starting') } })
    return getXModule2API().invoke('launch_app', {}).then(() => true).catch((e: any) => {
      const msg = String(e && e.message || e)
      const text = /not_available/.test(msg)
        ? t('settings.desktopApp.appNotIncluded')
        : /Unknown method|unknown method/i.test(msg)
          ? t('settings.desktopApp.hostTooOld')
          : t('settings.desktopApp.couldNotStart', { msg })
      this.setState({ connecting: false, connectMsg: { ok: false, text } })
      return false
    })
  }

  runTest = (attempt = 0) => {
    this.setState({ testRunning: true, logs: [] })
    getDesktopAppClient().runScript('extension-self-test', TEST_SCRIPT, (l) => {
      this.setState((s) => ({ logs: s.logs.concat([l]).slice(-40) }))
    }).catch((e) => {
      // the app runs one macro at a time: a run that is just finishing wins
      // the race with our click — wait a moment and try once more
      if (attempt === 0 && /already running/i.test(e.message)) {
        return new Promise(resolve => setTimeout(resolve, 800)).then(() => { this.runTest(1); throw new Error('__retry__') })
      }
      throw e
    }).then((r) => {
      this.setState({ testRunning: false })
      if (r.ok) message.success(t('settings.desktopApp.testOk'), 3)
      else message.error(t('settings.desktopApp.testFailed', { error: r.error }), 10)
    }).catch((e) => {
      if (e.message === '__retry__') return
      this.setState({ testRunning: false })
      message.error(e.message, 10)
    })
  }

  renderStatus () {
    const { status, connectMsg, connecting } = this.state
    const client = getDesktopAppClient()
    if (!client.connected || !status) {
      return (
        <div style={{ marginTop: 8 }}>
          {connectMsg && !connectMsg.ok && <div className="settings-err">{connectMsg.text}</div>}
          {!connectMsg && !connecting && <div className="settings-muted">{t('settings.desktopApp.notConnected')}</div>}
        </div>
      )
    }
    const p = status.permissions || {}
    const permText = (v: boolean | undefined) => v === undefined ? t('settings.desktopApp.permNa') : v ? t('settings.desktopApp.permGranted') : t('settings.desktopApp.permNotGranted')
    return (
      <div style={{ marginTop: 8, lineHeight: '22px' }}>
        <div className="settings-ok">{t('settings.desktopApp.connectedLine', { app: status.appVersion, host: status.hostVersion, port: client.port })}</div>
        <div>{t('settings.desktopApp.runPrefix')}{status.running ? <b>{t('settings.desktopApp.runRunning', { name: status.runName, secs: Math.round(status.runtimeS) })}</b> : (status.lastResult ? t('settings.desktopApp.runIdleLast', { result: status.lastResult }) : t('settings.desktopApp.runIdle'))}</div>
        <div>{t('settings.desktopApp.mcpLine', { status: status.mcp.status + (status.mcp.tool ? ` — ${status.mcp.tool}` : '') })}</div>
        {isMac() && <div>{t('settings.desktopApp.macPerms', { accessibility: permText(p.accessibility), screenRecording: permText(p.screenRecording) })}</div>}
        <div className="settings-muted">{t('settings.desktopApp.dataFolder', { dir: status.dataDir })}</div>
      </div>
    )
  }

  render () {
    const { config, updateConfig } = this.props
    const { status, connecting, xfileRootDir, logs, testRunning } = this.state
    const connected = !!getDesktopAppClient().connected && !!status
    return (
      <div className="desktop-app-pane">
        <p style={{ maxWidth: 720 }}>
          {t('settings.desktopApp.introA')}<code>{t('settings.desktopApp.apiName')}</code>{t('settings.desktopApp.introB')}
        </p>

        <div className="da-note-card" style={{ maxWidth: 720, marginTop: 12, padding: '10px 12px' }}>
          <b>{t('settings.desktopApp.sharedTitle')}</b>{t('settings.desktopApp.sharedA')}
          <code>{t('settings.desktopApp.techSettingsJson')}</code>{t('settings.desktopApp.sharedB')}
          <code>{t('settings.desktopApp.techKeysJson')}</code>{t('settings.desktopApp.sharedC')}
          <code>{t('settings.desktopApp.techFreeKey')}</code>{t('settings.desktopApp.sharedD')}
          <div style={{ marginTop: 6, fontFamily: 'monospace', fontSize: 12 }}>
            {this.state.sync && this.state.sync.paths ? this.state.sync.paths.homeDir : (this.state.xfileRootDir || t('settings.desktopApp.homeNotSet'))}
          </div>
          <div className="row" style={{ marginTop: 6, alignItems: 'center' }}>
            <Button size="small" loading={this.state.syncing} onClick={() => this.syncSharedFiles(true)}>{t('settings.desktopApp.syncNow')}</Button>
            <span className="settings-muted" style={{ marginLeft: 8, fontSize: 12 }}>
              {this.state.sync ? (
                this.state.sync.errors.length ? this.state.sync.errors.join('; ')
                  : this.state.sync.direction === 'none' ? t('settings.desktopApp.inSync')
                    : this.state.sync.direction === 'seeded' ? t('settings.desktopApp.seeded')
                      : (this.state.sync.direction === 'pulled' ? t('settings.desktopApp.pulled') : t('settings.desktopApp.written')) + this.state.sync.changed.join(', ')
              ) : ''}
            </span>
          </div>
        </div>


        <div className="row" style={{ marginTop: 12 }}>
          <Button onClick={() => this.connect(0)} loading={connecting} disabled={connecting}>
            {connected ? t('settings.desktopApp.reconnect') : t('settings.desktopApp.connect')}
          </Button>
          <Button style={{ marginLeft: 8 }} disabled={connecting} onClick={() => { this.launchApp().then((ok) => { if (ok) setTimeout(() => this.connect(1), 2000) }) }}>
            {t('settings.desktopApp.startApp')}
          </Button>
          <span className="settings-muted" style={{ marginLeft: 12 }}>{t('settings.desktopApp.localPort', { port: this.port() })}</span>
        </div>
        {this.renderStatus()}

        <h3 style={{ marginTop: 28 }}>{t('settings.desktopApp.macroFolder')}</h3>
        <HardDriveHint config={config} updateConfig={updateConfig} reason={t('settings.desktopApp.hddReason')} />
        <div className="row">
          <span>{xfileRootDir ? this.homeMacroDir() : t('settings.desktopApp.notSet')}</span>
        </div>
        <div className="settings-muted" style={{ marginTop: 4, maxWidth: 720 }}>
          {t('settings.desktopApp.macrosSubA')}<i>{t('settings.desktopApp.macrosSubEm')}</i>{t('settings.desktopApp.macrosSubB')}
          <a href="#desktop-automation">{t('settings.desktopApp.macrosSubLink')}</a>{t('settings.desktopApp.macrosSubEnd')}
        </div>
        {/* Nothing is pushed to the app any more (2026-09-09): failsafe corner,
            animations, AI provider, MCP bridge and the macro folder all come
            from the shared settings.json / keys.json that both sides read. */}

        <h3 style={{ marginTop: 28 }}>{t('settings.desktopApp.testTitle')}</h3>
        <div className="row">
          <Button onClick={() => this.runTest(0)} loading={testRunning} disabled={!connected || (status ? status.running : false)}>{t('settings.desktopApp.runTest')}</Button>
          <Button style={{ marginLeft: 8 }} danger disabled={!connected || !(status && status.running)} onClick={() => getDesktopAppClient().stop()}>{t('settings.desktopApp.stop')}</Button>
          <span className="settings-muted" style={{ marginLeft: 12 }}>{t('settings.desktopApp.testHint')}</span>
        </div>
        {logs.length > 0 && (
          <pre className="da-test-log" style={{ marginTop: 8, maxHeight: 220, overflow: 'auto', padding: 8, fontSize: 12 }}>
            {logs.map(l => `${l.time} [${l.kind}] ${l.text}`).join('\n')}
          </pre>
        )}

      </div>
    )
  }
}

export default connect(
  (state: State) => ({
    config: (state as any).config
  }),
  (dispatch: Dispatch) => bindActionCreators({ ...actions } as any, dispatch)
)(DesktopAppTab as any)
