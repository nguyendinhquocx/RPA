// Settings > Advanced > Replay — extracted from the old settings modal in
// header.js. The "If error happens in loop" and "Show notifications when
// recording" settings were removed in the move (2026-07 settings cleanup).
import React from 'react'
import { connect } from 'react-redux'
import { bindActionCreators, Dispatch } from 'redux'
import { Button, Checkbox, Form, Input, message, Modal, Select } from 'antd'

import { requestCrossPageForceReload } from '@/services/storage'

import * as actions from '@/actions'
import { Actions as simpleActions } from '@/actions/simple_actions'
import { t } from '@/i18n'
import { State } from '@/reducers/state'

interface ReplayTabProps {
  config: { [key: string]: any }
  updateConfig: (config: { [key: string]: any }) => void
  restoreDemoMacros: (kind: string) => Promise<any>
}

class ReplayTab extends React.Component<ReplayTabProps, { restoringDemos: string | null }> {
  state = { restoringDemos: null as string | null }

  restoreDemos = (kind: string, successText: string) => {
    if (this.state.restoringDemos) return
    // restore is a FACTORY RESET of the demo folder (deleted, then rewritten
    // fresh — see restoreDemoMacros): edited demos, stale copies and any of
    // the user's own macros saved inside that folder are removed with it, so
    // say so before doing it. Folder names as literals on purpose: importing
    // them from preinstall_macros would pull the whole demo set into the
    // settings bundle.
    const folder = kind === 'classic' ? 'Demo and QA Test Scripts (Classic)' : 'Demo and QA Test Scripts'
    Modal.confirm({
      title: t('settings.replay.restoreTitle'),
      content: t('settings.replay.restoreBody', { folder }),
      okText: t('settings.replay.restoreOk'),
      cancelText: t('common.cancel'),
      onOk: () => {
        this.setState({ restoringDemos: kind })
        return this.props.restoreDemoMacros(kind)
          // the restore ran in THIS page's storage manager — tell the side
          // panel / IDE window to reload their macro tree
          .then(() => requestCrossPageForceReload())
          .then(() => message.success(successText, 5))
          .catch((e: Error) => message.error(e.message))
          .finally(() => this.setState({ restoringDemos: null }))
      }
    })
  }

  onConfigChange = (key: string, val: any) => {
    this.props.updateConfig({ [key]: val })
  }

  render () {
    const { config } = this.props
    const onConfigChange = this.onConfigChange

    return (
      <Form layout="vertical">
        <Form.Item label={t('settings.replay.helper')}>
          <Checkbox
            onChange={(e: any) =>
              onConfigChange('playScrollElementsIntoView', e.target.checked)
            }
            checked={config.playScrollElementsIntoView}
          >
            {t('settings.replay.scrollIntoView')}
          </Checkbox>

          <Checkbox
            onChange={(e: any) =>
              onConfigChange('playHighlightElements', e.target.checked)
            }
            checked={config.playHighlightElements}
          >
            {t('settings.replay.browserAnimations')}
          </Checkbox>

          <Checkbox
            onChange={(e: any) =>
              onConfigChange('playDesktopAnimations', e.target.checked)
            }
            checked={config.playDesktopAnimations !== false}
          >
            {t('settings.replay.desktopAnimations')}
          </Checkbox>

          <Checkbox
            style={{ marginLeft: 24 }}
            disabled={config.playDesktopAnimations === false}
            onChange={(e: any) =>
              onConfigChange('desktopBorderCaptureVisible', e.target.checked)
            }
            checked={!!config.desktopBorderCaptureVisible}
          >
            {t('settings.replay.borderRemote')}
          </Checkbox>
        </Form.Item>

        <Form.Item
          label={
            <a target="_blank" href="https://go.ui.vision/?help=command_interval">
              {t('settings.replay.interval')}
            </a>
          }
        >
          <Select
            style={{ width: '200px' }}
            placeholder={t('settings.replay.intervalPh')}
            value={'' + config.playCommandInterval}
            onChange={(val) => onConfigChange('playCommandInterval', val)}
          >
            <Select.Option value={'0'}>{t('settings.replay.fast')}</Select.Option>
            <Select.Option value={'0.3'}>{t('settings.replay.medium')}</Select.Option>
            <Select.Option value={'2'}>{t('settings.replay.slow')}</Select.Option>
          </Select>
        </Form.Item>

        <Form.Item
          label={
            <a target="_blank" href="https://go.ui.vision/?help=timeout_pageload">
              {t('settings.replay.varTimeoutPageload')}
            </a>
          }
        >
          <Input
            type="number"
            min="0"
            style={{ width: '70px' }}
            value={config.timeoutPageLoad}
            onChange={(e) => onConfigChange('timeoutPageLoad', e.target.value)}
            placeholder={t('settings.replay.inSeconds')}
          />
          <span className="tip">{t('settings.replay.timeoutPageLoadTip')}</span>
        </Form.Item>

        <Form.Item
          label={
            <a target="_blank" href="https://go.ui.vision/?help=timeout_wait">
              {t('settings.replay.varTimeoutWait')}
            </a>
          }
        >
          <Input
            type="number"
            min="0"
            style={{ width: '70px' }}
            value={config.timeoutElement}
            onChange={(e) => onConfigChange('timeoutElement', e.target.value)}
            placeholder={t('settings.replay.inSeconds')}
          />
          <span className="tip">{t('settings.replay.timeoutElementTip')}</span>
        </Form.Item>
        <Form.Item
          label={
            <a target="_blank" href="https://go.ui.vision/?help=timeout_macro">
              {t('settings.replay.varTimeoutMacro')}
            </a>
          }
        >
          <Input
            type="number"
            min="0"
            style={{ width: '70px' }}
            value={config.timeoutMacro}
            onChange={(e) => onConfigChange('timeoutMacro', e.target.value)}
            placeholder={t('settings.replay.inSeconds')}
          />
          <span className="tip">{t('settings.replay.timeoutMacroTip')}</span>
        </Form.Item>
        <Form.Item
          label={
            <a target="_blank" href="https://go.ui.vision/?help=timeout_download">
              {t('settings.replay.varTimeoutDownload')}
            </a>
          }
        >
          <Input
            type="number"
            min="0"
            style={{ width: '70px' }}
            value={config.timeoutDownload}
            onChange={(e) => onConfigChange('timeoutDownload', e.target.value)}
            placeholder={t('settings.replay.inSeconds')}
          />
          <span className="tip">{t('settings.replay.timeoutDownloadTip')}</span>
        </Form.Item>
        <Form.Item label={t('settings.replay.techSupport')}>
          {/* one flex row: default-height buttons match the label's line
              height, so the label, the text and the buttons sit on one
              baseline (small buttons left the label hanging low) */}
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <span>{t('settings.replay.restoreDemos')}</span>
            {/* the restore writes ~50 macros plus csv/vision resources and
                takes many seconds — without the spinner the button looked
                hung until the toast finally appeared (user report) */}
            <Button
              loading={this.state.restoringDemos === 'js'}
              disabled={!!this.state.restoringDemos && this.state.restoringDemos !== 'js'}
              onClick={() => this.restoreDemos('js', t('settings.replay.restoredJs'))}
            >
              {t('settings.replay.jsBtn')}
            </Button>
            <Button
              loading={this.state.restoringDemos === 'classic'}
              disabled={!!this.state.restoringDemos && this.state.restoringDemos !== 'classic'}
              onClick={() => this.restoreDemos('classic', t('settings.replay.restoredClassic'))}
            >
              {t('settings.replay.classicBtn')}
            </Button>
          </div>
          <div style={{ fontSize: '12px', opacity: 0.75, marginTop: '8px' }}>
            {t('settings.replay.restoreNote')}
          </div>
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
)(ReplayTab as any)
