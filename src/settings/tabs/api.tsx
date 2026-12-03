// Settings > API — extracted from the old settings modal in header.js.
// The embedded-macro website whitelist modal moved here with it.
import React from 'react'
import { connect } from 'react-redux'
import { bindActionCreators, Dispatch } from 'redux'
import { Button, Checkbox, Form, Input, message, Modal } from 'antd'

import * as actions from '@/actions'
import { Actions as simpleActions } from '@/actions/simple_actions'
import { t } from '@/i18n'
import { generateEmptyHtml } from '@/common/convert_utils'
import FileSaver from '@/common/lib/file_saver'
import { State } from '@/reducers/state'

interface ApiTabProps {
  config: { [key: string]: any }
  updateConfig: (config: { [key: string]: any }) => void
}

interface ApiTabState {
  showWhiteList: boolean
  websiteWhiteListText: string
}

class ApiTab extends React.Component<ApiTabProps, ApiTabState> {
  state: ApiTabState = {
    showWhiteList: false,
    websiteWhiteListText: ''
  }

  onConfigChange = (key: string, val: any) => {
    this.props.updateConfig({ [key]: val })
  }

  openWhiteList = () => {
    this.setState({
      showWhiteList: true,
      websiteWhiteListText: (this.props.config.websiteWhiteList || []).join('\n')
    })
  }

  renderWhiteListModal () {
    return (
      <Modal
        title={t('settings.api.wlTitle')}
        className="whitelist-modal"
        width={450}
        okText={t('common.save')}
        open={this.state.showWhiteList}
        onCancel={() => this.setState({ showWhiteList: false })}
        onOk={() => {
          const text = this.state.websiteWhiteListText
          const lines = text
            .split(/\n/g)
            .map((str) => str.trim())
            .filter((str) => str.length > 0)

          this.props.updateConfig({ websiteWhiteList: lines })
          this.setState({ showWhiteList: false })
          message.success(t('settings.api.saved'))

          return Promise.resolve(true)
        }}
      >
        <p style={{ marginBottom: '10px' }}>
          {t('settings.api.wlIntro')}<em>{t('settings.api.wlIntroEm')}</em>{t('settings.api.wlIntro2')}
        </p>
        <Input.TextArea
          placeholder={t('settings.api.wlPlaceholder')}
          autoSize={{ minRows: 6, maxRows: 12 }}
          value={this.state.websiteWhiteListText}
          style={{ resize: 'vertical' }}
          onChange={(e) => this.setState({ websiteWhiteListText: e.target.value })}
        />
        <p style={{ color: 'green', marginTop: '20px' }}>
          <a
            style={{ float: 'right', marginLeft: '20px' }}
            href="https://go.ui.vision/?help=website_whitelist"
            target="_blank"
          >
            {t('settings.common.moreInfo')}
          </a>
          {t('settings.api.wlTrust')}
        </p>
      </Modal>
    )
  }

  render () {
    const { config } = this.props
    const onConfigChange = this.onConfigChange

    return (
      <div className="api-pane">
        <p>
          {t('settings.api.intro')}
          <a href="https://go.ui.vision/?help=cmdline" target="_blank">
            {t('settings.common.moreInfo')}
          </a>
          {t('settings.api.introEnd')}
        </p>

        <p>
          <Button
            type="primary"
            onClick={() => {
              const str = generateEmptyHtml()
              const blob = new Blob([str], {
                type: 'text/plain;charset=utf-8'
              })

              FileSaver.saveAs(blob, `ui.vision.html`, true)
            }}
          >
            {t('settings.api.autostartBtn')}
          </Button>
        </p>

        <Form layout="vertical">
          <Form.Item
            label={
              <a target="_blank" href="https://go.ui.vision/?help=cmdline">
                {t('settings.api.allowCmdLine')}
              </a>
            }
          >
            <Checkbox
              onChange={(e: any) =>
              onConfigChange('allowRunFromBookmark', e.target.checked)
              }
              checked={config.allowRunFromBookmark}
            >
              {t('settings.api.bookmarklets')}
            </Checkbox>
            <Checkbox
              onChange={(e: any) =>
              onConfigChange('allowRunFromFileSchema', e.target.checked)
              }
              checked={config.allowRunFromFileSchema}
            >
              {t('settings.api.runLocalFiles')}
            </Checkbox>
            <Checkbox
              onChange={(e: any) =>
              onConfigChange('allowRunFromHttpSchema', e.target.checked)
              }
              checked={config.allowRunFromHttpSchema}
            >
              {t('settings.api.runPublicSites')}
              <a
                href="#"
                style={{
                  position: 'relative',
                  marginLeft: '10px',
                  padding: '15px 0'
                }}
                onClick={(e) => {
                  e.stopPropagation()
                  e.preventDefault()
                  this.openWhiteList()
                }}
              >
                {t('settings.api.editWhitelist')}
              </a>
            </Checkbox>
          </Form.Item>
        </Form>

        <p style={{ marginTop: '20px' }}>
          {t('settings.api.mcpNote')}
          <a
            href="#ai"
            onClick={(e) => {
              e.preventDefault()
              window.location.hash = 'ai'
            }}
          >
            {t('settings.api.mcpNoteLink')}
          </a>
          {t('settings.api.mcpNoteEnd')}
        </p>

        {this.renderWhiteListModal()}
      </div>
    )
  }
}

export default connect(
  (state: State) => ({
    config: (state as any).config
  }),
  (dispatch: Dispatch) => bindActionCreators({ ...actions, ...simpleActions } as any, dispatch)
)(ApiTab as any)
