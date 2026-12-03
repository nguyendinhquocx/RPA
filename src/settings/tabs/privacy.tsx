import { isFreeUsageTier, usageStatisticsDefault } from '@/services/usage/preferences'
import React, { useState } from 'react'
import { connect } from 'react-redux'
import { Switch, Button, Modal } from 'antd'
import * as actions from '@/actions'
import { t } from '@/i18n'
import storage from '@/common/storage'

function PrivacyTab({ config, updateConfig }: any) {
  const [preview, setPreview] = useState('')
  const freeTier = isFreeUsageTier(config)
  return <div>
    <h3>{t('settings.privacy.title')}</h3>
    <Switch aria-label={t('settings.privacy.title')} checked={usageStatisticsDefault(config)}
      onChange={value => {
        if (freeTier && !value) {
          Modal.info({
            title: t('settings.privacy.otherAiFirstTitle'),
            content: t('settings.privacy.otherAiFirstBody')
          })
          return
        }
        updateConfig({ shareUsageStatistics: value })
        if (value) Modal.success({ title: t('settings.privacy.thanksTitle'), content: t('settings.privacy.thanksBody') })
      }} />
    <br /><br />
    <p>{t('settings.privacy.p1')}</p>
    <p>{t('settings.privacy.p2')}</p>
    <p>{t('settings.privacy.p3')}</p>
    <p>{t('settings.privacy.p4')}</p>
    <p>{t('settings.privacy.p5')}</p>
    <Button onClick={async () => setPreview(JSON.stringify((await storage.get('usageStatisticsV1')) || { days: {} }, null, 2))}>
      {t('settings.privacy.viewCounts')}
    </Button>
    {preview && <pre style={{ maxHeight: 360, overflow: 'auto' }}>{preview}</pre>}
  </div>
}
export default connect((state: any) => ({ config: state.config }), { updateConfig: actions.updateConfig })(PrivacyTab)
