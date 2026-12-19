// Settings > XModules — extracted from the old settings modal in header.js
import React from 'react'
import { connect } from 'react-redux'
import { bindActionCreators, Dispatch } from 'redux'
import { Button, Input, message } from 'antd'

import * as actions from '@/actions'
import { Actions as simpleActions } from '@/actions/simple_actions'
import { t } from '@/i18n'
import { compose, setIn, updateIn } from '@/common/utils'
import Ext from '@/common/web_extension'
import { isMac } from '@/common/ts_utils'
import { getStorageManager, StorageManagerEvent, StorageStrategyType } from '@/services/storage'
import { saveXFileHome, changeStorageMode } from '@/services/storage/fresh/runtime'
import { getXDesktop } from '@/services/xmodules/xdesktop'
import { getXFile } from '@/services/xmodules/xfile'
import { getXUserIO } from '@/services/xmodules/x_user_io'
import { getNativeXYAPI, MouseButton, MouseEventType } from '@/services/xy'
import { getNativeCVAPI } from '@/services/desktop'
import { State } from '@/reducers/state'

type InputTestResult = {
  ok: boolean
  title: string
  detail: string
}

type ShotTestResult = {
  ok: boolean
  title: string
  detail: string
  preview?: string
}

interface XModulesTabProps {
  config: { [key: string]: any }
  updateConfig: (config: { [key: string]: any }) => void
}

interface XModulesTabState {
  xModuleData: { [key: string]: any }
  xFileRootDirChanged: boolean
  inputTest: InputTestResult | null
  inputTesting: boolean
  shotTest: ShotTestResult | null
  shotTesting: boolean
}

class XModulesTab extends React.Component<XModulesTabProps, XModulesTabState> {
  state: XModulesTabState = {
    xModuleData: {},
    xFileRootDirChanged: false,
    inputTest: null,
    inputTesting: false,
    shotTest: null,
    shotTesting: false
  }

  componentDidMount () {
    this.initXModules()
  }

  initXModules () {
    const xModules: any[] = [getXFile(), getXUserIO(), getXDesktop()]

    Promise.all(
      xModules.map((mod) => {
        // Note: call init config for each xmodule and discard any error
        return mod
          .initConfig()
          .catch(() => {})
          .then(() => mod.getVersion())
          .then((versionInfo: any) => {
            if (versionInfo.installed) {
              return mod
                .sanityCheck()
                .then(
                  () => ({ error: null }),
                  (e: Error) => ({ error: e.message })
                )
                .then((checkResult: any) => ({ versionInfo, checkResult }))
            } else {
              return { versionInfo, checkResult: null }
            }
          })
      })
    ).then((results) => {
      const xModuleData = results.reduce((prev: any, r: any, i: number) => {
        prev[xModules[i].getName()] = {
          ...r.versionInfo,
          checkResult: r.checkResult,
          config: xModules[i].getCachedConfig()
        }
        return prev
      }, {})

      this.setState({ xModuleData, xFileRootDirChanged: false })
    })
  }

  // "Installed" only means the native host answered getVersion. It says
  // NOTHING about whether the events that host posts actually reach the
  // screen: on macOS, without an Accessibility grant, CGEventPost silently
  // succeeds and the OS discards the event. Every macro then fails somewhere
  // far away ("element not found", "click never reached the page") with no
  // hint that input was never delivered.
  //
  // So actually deliver one. Park the OS cursor at the centre of THIS window
  // and let this very page say whether it arrived: a mousemove carries
  // clientX/clientY, so the page measures the result instead of trusting the
  // host's "true". That also checks the coordinate conversion for free — a
  // pointer that lands somewhere else reports the ratio it actually hit.
  testDesktopInput = () => {
    const api: any = getNativeXYAPI()
    const expectX = Math.round(window.innerWidth / 2)
    const expectY = Math.round(window.innerHeight / 2)
    let got: { x: number, y: number } | null = null

    const onMove = (e: any) => { got = { x: e.clientX, y: e.clientY } }
    const finish = (r: InputTestResult) => {
      window.removeEventListener('mousemove', onMove, true)
      this.setState({ inputTest: r, inputTesting: false })
    }

    this.setState({ inputTesting: true, inputTest: null })
    window.addEventListener('mousemove', onMove, true)

    // viewport origin in CSS points: exact on Firefox, derived on Chrome
    const moz = (window as any).mozInnerScreenX
    const originX = typeof moz !== 'undefined' ? moz : window.screenLeft
    const originY = typeof moz !== 'undefined'
      ? (window as any).mozInnerScreenY
      : window.screenTop + (window.outerHeight - window.innerHeight)

    // CSS POINTS, un-scaled. sendDesktopMouseEvent applies getScalingFactor()
    // itself — dpr on Windows, 1 on macOS, where the native host takes points —
    // so its input is points on both platforms. (An earlier version of this
    // test multiplied by the backing scale, aimed at twice the distance, missed
    // the window and then blamed Accessibility for it. Desktop-scope FINDERS
    // return points too; only ai.find hands back capture pixels, and it divides
    // them itself.)
    Promise.resolve()
      .then(() => {
        return api.sendDesktopMouseEvent({
          type: MouseEventType.Move,
          button: MouseButton.Left,
          x: originX + expectX,
          y: originY + expectY
        })
      })
      .then(() => new Promise((resolve) => setTimeout(resolve, 900)))
      .then(() => {
        if (!got) {
          finish({
            ok: false,
            title: t('settings.xmodules.inputNoArriveTitle'),
            detail: t('settings.xmodules.inputNoArriveBase') +
              (isMac()
                ? t('settings.xmodules.inputNoArriveMac')
                : t('settings.xmodules.inputNoArriveWin'))
          })
          return
        }

        const dx = (got as any).x - expectX
        const dy = (got as any).y - expectY

        if (Math.abs(dx) <= 12 && Math.abs(dy) <= 12) {
          finish({
            ok: true,
            title: t('settings.xmodules.inputOkTitle'),
            detail: t('settings.xmodules.inputOkDetail', { distance: Math.max(Math.abs(dx), Math.abs(dy)) })
          })
          return
        }

        const ratioX = expectX ? ((got as any).x + 0) / expectX : 0
        finish({
          ok: false,
          title: t('settings.xmodules.inputWrongTitle'),
          detail: t('settings.xmodules.inputWrongDetail', { x: expectX, y: expectY, ax: (got as any).x, ay: (got as any).y, dx, dy, ratio: ratioX.toFixed(2), dpr: window.devicePixelRatio })
        })
      })
      .catch((e: Error) => {
        finish({
          ok: false,
          title: t('settings.xmodules.inputUnreachableTitle'),
          detail: t('settings.xmodules.inputUnreachableDetail', { error: e && e.message ? e.message : e })
        })
      })
  }

  // "Installed" only means the CV host answered getVersion — it says nothing
  // about whether the host can actually SEE the screen. On macOS a desktop
  // capture needs Screen Recording permission, and without it the failure is
  // silent and wears two disguises: either no file is produced at all, or one
  // is produced showing the wallpaper with every window missing. Both reach a
  // macro as "OCR found nothing" / "no image matched >= 0.75", which points at
  // the reader or the anchor images and sends people to fix the wrong thing.
  //
  // So take a real capture and SHOW it. The picture answers in one look what a
  // pass/fail line cannot: no file (host cannot capture), wallpaper only (no
  // Screen Recording), or the actual screen (capture is fine — any macro
  // failure is downstream, in OCR or the images).
  testDesktopScreenshot = () => {
    const finish = (r: ShotTestResult) => this.setState({ shotTest: r, shotTesting: false })
    this.setState({ shotTesting: true, shotTest: null })

    const cv: any = getNativeCVAPI()

    cv.captureDesktop({})
      .then((filePath: string) => {
        if (!filePath) throw new Error('the host returned no file path')
        return cv.readFileAsDataURL(filePath, true).then((dataUrl: string) => ({ filePath, dataUrl }))
      })
      .then(({ filePath, dataUrl }: { filePath: string, dataUrl: string }) => {
        if (!dataUrl || dataUrl.length < 128) {
          throw new Error(`the capture file at '${filePath}' is empty`)
        }

        return new Promise<void>((resolve) => {
          const img = new Image()
          img.onload = () => {
            finish({
              ok: true,
              title: t('settings.xmodules.shotOkTitle', { w: img.naturalWidth, h: img.naturalHeight }),
              detail: t('settings.xmodules.shotOkDetail'),
              preview: dataUrl
            })
            resolve()
          }
          img.onerror = () => {
            finish({
              ok: false,
              title: t('settings.xmodules.shotNotImageTitle'),
              detail: t('settings.xmodules.shotNotImageDetail', { path: filePath })
            })
            resolve()
          }
          img.src = dataUrl
        })
      })
      .catch((e: Error) => {
        const msg = (e && e.message) || String(e)
        finish({
          ok: false,
          title: t('settings.xmodules.shotNoCaptureTitle'),
          detail: msg + '. ' + (isMac()
            ? t('settings.xmodules.shotNoCaptureMac')
            : t('settings.xmodules.shotNoCaptureOther'))
        })
      })
  }

  refreshModuleStatus = (mod: any) => {
    mod.getVersion().then((data: any) => {
      const { installed, version } = data
      const msg = installed ? t('settings.common.installedVersion', { version }) : t('settings.common.notInstalled')
      message.info(t('settings.common.statusUpdated', { status: msg }))

      const p = !installed || !mod.initConfig ? Promise.resolve() : mod.initConfig()

      Promise.resolve(p).catch(() => {}).then(() => {
        this.setState(
          updateIn(
            ['xModuleData', mod.getName()],
            (orig: any) => ({ ...orig, ...data, config: mod.getCachedConfig() }),
            this.state
          )
        )
      })
    })
  }

  renderModuleStatus (mod: any) {
    const data = this.state.xModuleData[mod.getName()]

    return (
      <div className="xmodule-status">
        <label>{t('settings.xmodules.statusLabel')}</label>

        {data && data.installed ? (
          <div className="status-box">
            <span>{t('settings.common.installedVersion', { version: data.version })}</span>
            <a
              target="_blank"
              href={mod.checkUpdateLink(
                data && data.version,
                Ext.runtime.getManifest().version
              )}
            >
              {t('settings.xmodules.checkUpdate')}
            </a>
          </div>
        ) : (
          <div className="status-box">
            <span>{t('settings.common.notInstalled')}</span>
            <a href={mod.downloadLink()} target="_blank">
              {t('settings.xmodules.downloadIt')}
            </a>
          </div>
        )}
      </div>
    )
  }

  render () {
    const xFileData = this.state.xModuleData[getXFile().getName()]

    return (
      <div className="xmodules-pane">
        <div className="xmodule-item">
          <div className="xmodule-title">
            <span>
              <b>{t('settings.xmodules.fileAccess')}</b>{t('settings.xmodules.fileAccessDesc')}
            </span>
            <a href={getXFile().infoLink()} target="_blank">
              {t('settings.common.moreInfo')}
            </a>
            <Button type="primary" onClick={() => this.refreshModuleStatus(getXFile())}>
              {t('settings.xmodules.testIt')}
            </Button>
          </div>

          {this.renderModuleStatus(getXFile())}

          <div className="xmodule-settings">
            <h3>{t('settings.xmodules.settingsTitle')}</h3>
            <div className="xmodule-settings-item">
              <div className="settings-detail">
                <label>{t('settings.xmodules.homeFolder')}</label>
                <div className="settings-detail-content">
                  <Input
                    type="text"
                    value={getXFile().getCachedConfig().rootDir}
                    disabled={!(xFileData && xFileData.installed)}
                    onChange={(e) => {
                      const rootDir = e.target.value

                      this.setState(
                        compose(
                          setIn(
                            ['xModuleData', getXFile().getName(), 'config', 'rootDir'],
                            rootDir
                          ),
                          setIn(['xFileRootDirChanged'], true)
                        )(this.state)
                      )

                      // State only while typing: persisting rootDir per
                      // keystroke would bypass the Home journal. The
                      // blur handler below saves transactionally.
                    }}
                    onBlur={() => {
                      if (this.state.xFileRootDirChanged) {
                        this.setState({ xFileRootDirChanged: false })

                        const name = getXFile().getName()
                        const newRoot = String((((this.state.xModuleData || {})[name] || {}).config || {}).rootDir || '').trim()
                        const prevRoot = getXFile().getCachedConfig().rootDir
                        const save = prevRoot
                          ? saveXFileHome(newRoot, this.props.config.macroDir)
                          : changeStorageMode(getStorageManager().getCurrentStrategyType() || StorageStrategyType.Browser, { rootDir: newRoot })
                        save
                          .then(() => getXFile().getConfig().catch(() => null))
                          .then(
                            () => {
                              this.setState(
                                setIn(
                                  ['xModuleData', getXFile().getName(), 'checkResult'],
                                  { error: null },
                                  this.state
                                )
                              )

                              getStorageManager().emit(StorageManagerEvent.RootDirChanged)
                            },
                            (e: Error) => {
                              this.setState(
                                setIn(
                                  ['xModuleData', getXFile().getName(), 'checkResult'],
                                  { error: e.message },
                                  this.state
                                )
                              )
                            }
                          )
                      }
                    }}
                  />

                  {xFileData &&
                  xFileData.checkResult &&
                  xFileData.checkResult.error ? (
                    <div className="check-result">
                      {xFileData.checkResult.error}
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="settings-desc">
                {t('settings.xmodules.homeDesc')}
              </div>
            </div>
          </div>
        </div>

        <div className="xmodule-item">
          <div className="xmodule-title">
            <span>
              <b>{t('settings.xmodules.realUser')}</b>{t('settings.xmodules.realUserDesc')}
            </span>
            <a href={getXUserIO().infoLink()} target="_blank">
              {t('settings.common.moreInfo')}
            </a>
            <Button type="primary" onClick={() => this.refreshModuleStatus(getXUserIO())}>
              {t('settings.xmodules.testIt')}
            </Button>
            <Button
              style={{ marginLeft: '8px' }}
              loading={this.state.inputTesting}
              onClick={this.testDesktopInput}
              title={t('settings.xmodules.inputTestTitle')}
            >
              {t('settings.xmodules.testRealInput')}
            </Button>
          </div>

          {this.renderModuleStatus(getXUserIO())}

          {/* The test MOVES the real pointer, so a hand on the mouse or
              trackpad invalidates it: that movement fires its own mousemove
              and the test would read it as the XModule's. Say so while it
              runs, not afterwards. */}
          {this.state.inputTesting ? (
            <div className="check-result settings-warn-bold" style={{ marginTop: '8px' }}>
              {t('settings.common.movingPointer')}
            </div>
          ) : null}

          {this.state.inputTest ? (
            <div
              className="check-result"
              style={{ marginTop: '8px' }}
            >
              <div className={this.state.inputTest.ok ? 'settings-ok' : 'settings-err'} style={{ fontWeight: 'bold' }}>
                {this.state.inputTest.title}
              </div>
              <div style={{ marginTop: '4px' }}>{this.state.inputTest.detail}</div>
            </div>
          ) : null}
        </div>

        <div className="xmodule-item">
          <div className="xmodule-title">
            <span>
              <b>{t('settings.xmodules.desktopAuto')}</b>{t('settings.xmodules.desktopAutoDesc')}
            </span>
            <a href={getXDesktop().infoLink()} target="_blank">
              {t('settings.common.moreInfo')}
            </a>
            <Button type="primary" onClick={() => this.refreshModuleStatus(getXDesktop())}>
              {t('settings.xmodules.testIt')}
            </Button>
            <Button
              style={{ marginLeft: '8px' }}
              loading={this.state.shotTesting}
              onClick={this.testDesktopScreenshot}
              title={t('settings.xmodules.shotTestTitle')}
            >
              {t('settings.xmodules.testScreenshot')}
            </Button>
          </div>

          {this.renderModuleStatus(getXDesktop())}

          {this.state.shotTest ? (
            <div
              className="check-result"
              style={{ marginTop: '8px' }}
            >
              <div className={this.state.shotTest.ok ? 'settings-ok' : 'settings-err'} style={{ fontWeight: 'bold' }}>
                {this.state.shotTest.title}
              </div>
              <div style={{ marginTop: '4px' }}>{this.state.shotTest.detail}</div>
              {this.state.shotTest.preview ? (
                <img
                  src={this.state.shotTest.preview}
                  alt={t('settings.xmodules.altCapture')}
                  className="img-frame"
                  style={{
                    display: 'block',
                    marginTop: '8px',
                    maxWidth: '100%',
                    borderRadius: '3px'
                  }}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    )
  }
}

export default connect(
  (state: State) => ({
    config: (state as any).config
  }),
  (dispatch: Dispatch) => bindActionCreators({ ...actions, ...simpleActions } as any, dispatch)
)(XModulesTab as any)
