// Settings > General — extracted from the old settings modal in header.js
import React from 'react'
import { connect } from 'react-redux'
import { bindActionCreators, Dispatch } from 'redux'
import { Checkbox, Form, message, Modal, Select } from 'antd'

import * as actions from '@/actions'
import { Actions as simpleActions } from '@/actions/simple_actions'
import { t } from '@/i18n'
import { goUivUrl } from '@/common/uiv_link'
import { getStorageManager, StorageManagerEvent, StorageStrategyType, requestCrossPageForceReload } from '@/services/storage'
import { State } from '@/reducers/state'
import { hostConnectDiagnosisOf } from '@/services/xmodules2/native'
import { changeStorageMode } from '@/services/storage/fresh/runtime'

interface GeneralTabProps {
  config: { [key: string]: any }
  updateConfig: (config: { [key: string]: any }) => void
}

class GeneralTab extends React.Component<GeneralTabProps> {

  onConfigChange = (key: string, val: any) => {
    this.props.updateConfig({ [key]: val })
  }

  // same flow as the IDE's storage-mode selector: validate availability,
  // then switch — the storage manager emits events that reload all resources
  onTryToChangeStorageMode = (storageMode: string) => {
    const man = getStorageManager()

    // Destination changes go through the journal transaction (validates
    // host/Home/probe for XFile, then atomically applies config+authority).
    changeStorageMode(storageMode)
      .then(() => man.setCurrentStrategyType(storageMode))
      .catch((e: Error) => {
        // hard-drive mode needs the FileAccess XModule — explain why the
        // selection snaps back to "in browser" instead of silently reverting
        Modal.confirm({
          title: t('settings.general.hddTitle'),
          content: (
            <div>
              <p style={{ marginBottom: '10px' }}>
                {t('settings.general.hddBody1')}<b>{t('settings.general.hddBody1Bold')}</b>{t('settings.general.hddBody2')}
              </p>
              <p style={{ marginBottom: '10px' }}>
                {t('settings.general.hddBody3')}
              </p>
              {(() => {
                // the browser's own reason, classified: "not registered",
                // "refuses this extension", "could not run" each need a
                // different fix, and a bare message read as "not installed"
                const diag = hostConnectDiagnosisOf(e)
                return diag
                  ? <div style={{ marginBottom: 0 }}><b>{diag.title}</b><div className="settings-muted" style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{diag.detail}</div></div>
                  : <p className="settings-muted" style={{ marginBottom: 0 }}>({e.message})</p>
              })()}
            </div>
          ),
          okText: t('settings.general.hddOk'),
          cancelText: t('common.cancel'),
          onOk: () => {
            window.location.hash = 'desktop-automation'
          }
        })
      })
  }

  render () {
    const { config } = this.props
    const onConfigChange = this.onConfigChange

    return (
      <Form layout="vertical">
        <Form.Item label={t('settings.general.sidePanel')}>
          <Checkbox
            onChange={(e: any) => {
              onConfigChange('showSidePanel', e.target.checked)
            }}
            checked={config.showSidePanel}
          >
            {t('settings.general.openByDefault')}
          </Checkbox>
          {/* the "Side Panel is on the left" checkbox is gone: since v10.0.76
              the viewport origin is MEASURED from trusted mouse events, which
              already include a left-docked panel — the manual correction it
              drove became a double-count (see getSidePanelWidth's tombstone in
              modules/helper.ts). The config key stays in storage, ignored. */}
        </Form.Item>
        <Form.Item
          label={
            <a target="_blank" href="https://go.ui.vision/?help=storage_mode">
              {t('settings.general.storageMode')}
            </a>
          }
        >
          <Select
            style={{ width: '220px' }}
            value={config.storageMode}
            onChange={this.onTryToChangeStorageMode}
          >
            <Select.Option value={StorageStrategyType.Browser}>
              {t('settings.general.storageBrowser')}
            </Select.Option>
            <Select.Option value={StorageStrategyType.XFile}>
              {t('settings.general.storageXFile')}
            </Select.Option>
          </Select>
          {getStorageManager().isXFileMode() ? (
            <a
              style={{ marginLeft: '10px' }}
              onClick={(e) => {
                e.preventDefault()
                // local emit reaches only THIS page; the nonce reaches the
                // side panel / IDE window, where the file tree actually lives
                getStorageManager().emit(StorageManagerEvent.ForceReload)
                requestCrossPageForceReload()
                message.info(t('files.reloaded'))
              }}
            >
              {t('settings.general.reloadFiles')}
            </a>
          ) : null}
        </Form.Item>
        <Form.Item label={t('settings.general.colorTheme')}>
          <Checkbox
            onChange={(e: any) => {
              const useDarkTheme = e.target.checked
              onConfigChange('useDarkTheme', useDarkTheme)
              document.documentElement.setAttribute('data-theme', useDarkTheme ? 'dark' : 'light')
            }}
            checked={config.useDarkTheme}
            style={{ marginBottom: 0 }}
          >
            {t('settings.general.useDark')}
            <a
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                window.open(goUivUrl('https://go.ui.vision/?help=darkmode'))
              }}
            >
              {t('settings.general.darkBetaLink')}
            </a>
            )
          </Checkbox>
        </Form.Item>
      </Form>
    )
  }
}

export default connect(
  (state: State) => ({
    config: (state as any).config
  }),
  (dispatch: Dispatch) => bindActionCreators({ ...actions, ...simpleActions } as any, dispatch)
)(GeneralTab as any)
