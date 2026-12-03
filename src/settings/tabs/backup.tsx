// Settings > Backup — extracted from the old settings modal in header.js
import React from 'react'
import { connect } from 'react-redux'
import { bindActionCreators, Dispatch } from 'redux'
import { Button, Checkbox, Input, message } from 'antd'

import * as actions from '@/actions'
import { Actions as simpleActions } from '@/actions/simple_actions'
import { t } from '@/i18n'
import { restoreBackup } from '@/services/backup/restore'
import { getStorageManager, StorageManagerEvent, requestCrossPageForceReload } from '@/services/storage'
import { State } from '@/reducers/state'

interface BackupTabProps {
  config: { [key: string]: any }
  updateConfig: (config: { [key: string]: any }) => void
  runBackup: () => Promise<{ macro: number, csv: number, screenshot: number, vision: number }>
  setMacroFolderStructure: (entryNodes: any[]) => void
  addLog: (type: string, text: string) => void
}

interface BackupTabState {
  backingUp: boolean
  macrosLoaded: boolean
}

class BackupTab extends React.Component<BackupTabProps, BackupTabState> {
  zipFileInput: HTMLInputElement | null = null

  state: BackupTabState = {
    backingUp: false,
    macrosLoaded: false
  }

  // runBackup() takes the macros to archive from the redux macro tree, which
  // the panel/IDE fill on startup — this page does not load resources at all,
  // so without this the ZIP would silently contain everything EXCEPT macros.
  componentDidMount () {
    getStorageManager().getMacroStorage().listR()
      .then((entryNodes: any[]) => {
        this.props.setMacroFolderStructure(entryNodes)
        this.setState({ macrosLoaded: true })
      })
      .catch((e: Error) => {
        console.error('could not load the macro list for backup', e)
        message.error(t('settings.backup.readListFailed', { error: e && e.message ? e.message : String(e) }), 6)
      })
  }

  onConfigChange = (key: string, val: any) => {
    this.props.updateConfig({ [key]: val })
  }

  // The ZIP is built in this page and handed to the browser's download flow;
  // without an explicit result message a successful backup looked like a
  // no-op (the download lands silently in the downloads bar).
  onRunBackup = () => {
    this.setState({ backingUp: true })

    Promise.resolve(this.props.runBackup())
      .then((count: any) => {
        const parts = count
          ? [
            t('settings.backup.partMacros', { count: count.macro }),
            t('settings.backup.partCsv', { count: count.csv }),
            t('settings.backup.partShots', { count: count.screenshot }),
            t('settings.backup.partVision', { count: count.vision })
          ]
          : []
        message.success(
          parts.length
            ? t('files.backupCreated', { parts: parts.join(', ') })
            : t('files.backupCreatedPlain'),
          6
        )
      })
      .catch((e: Error) => {
        message.error(t('files.backupFailed', { error: e && e.message ? e.message : String(e) }), 6)
        console.error(e)
      })
      .then(() => {
        this.setState({ backingUp: false })
      })
  }

  render () {
    const { config } = this.props
    const onConfigChange = this.onConfigChange

    return (
      <div className="backup-pane">
        <h4>{t('settings.backup.title')}</h4>
        <p>
          {t('settings.backup.intro')}<em>{t('settings.backup.introEm')}</em>{t('settings.backup.intro2')}
        </p>
        <div className="row">
          <Checkbox
            onChange={(e: any) =>
              onConfigChange('enableAutoBackup', e.target.checked)
            }
            checked={config.enableAutoBackup}
          >
            {t('settings.backup.remindEvery')}
          </Checkbox>
          <Input
            type="number"
            min={1}
            disabled={!config.enableAutoBackup}
            value={config.autoBackupInterval}
            onChange={(e) => onConfigChange('autoBackupInterval', e.target.value)}
            style={{ width: '60px', margin: '0 8px' }}
          />
          <span>{t('settings.backup.days')}</span>
        </div>
        <div className="row">
          <p>{t('settings.backup.includesA')}<span style={{ fontWeight: 'bold' }}>{t('settings.backup.includesBold')}</span>{t('settings.backup.includesB')}</p>
        </div>
        <div className="row">
          <Button
            type="primary"
            loading={this.state.backingUp}
            disabled={!this.state.macrosLoaded}
            onClick={this.onRunBackup}
          >
            {t('settings.backup.runNow')}
          </Button>
          <span> {t('settings.backup.runNowHint')}</span>
        </div>
        <div style={{ paddingTop: '30px' }} className="row">
          <Button
            type="primary"
            onClick={() => {
              const $input = document.getElementById('select_zip_file')
              if ($input) {
                $input.click()
              }
            }}
          >
            {t('settings.backup.restoreBtn')}
          </Button>
          <span>
            {t('settings.backup.restoreHint')}
            <a href="https://go.ui.vision/?help=bkup_import" target="_blank">
              {t('settings.common.moreInfo')}
            </a>
            ).{' '}
          </span>

          <input
            type="file"
            accept=".zip"
            id="select_zip_file"
            ref={(ref) => {
              this.zipFileInput = ref
            }}
            style={{ display: 'none' }}
            onChange={(e) => {
              setTimeout(() => {
                if (this.zipFileInput) this.zipFileInput.value = null as any
              }, 500)

              const file = e.target.files && e.target.files[0]
              if (!file) return

              restoreBackup({
                file,
                storage: getStorageManager().getCurrentStrategyType()
              }).then(
                (result: any) => {
                  // local emit reaches only this page — the nonce tells the
                  // side panel / IDE window to reload their file trees too
                  getStorageManager().emit(StorageManagerEvent.ForceReload)
                  requestCrossPageForceReload()
                  message.success(t('settings.backup.restored'))

                  this.props.addLog(
                    'info',
                    [
                      t('settings.backup.restored'),
                      t('settings.backup.partMacros', { count: result.count.macro }),
                      t('settings.backup.partCsv', { count: result.count.csv }),
                      t('settings.backup.partShots', { count: result.count.screenshot }),
                      t('settings.backup.partVision', { count: result.count.vision })
                    ].join('\n')
                  )
                },
                (e: Error) => {
                  message.error(t('settings.backup.restoreFailed', { error: e.message }))
                  console.error(e)
                }
              )
            }}
          />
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
)(BackupTab as any)
