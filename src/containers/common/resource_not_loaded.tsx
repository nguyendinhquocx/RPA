import React from 'react'
import { Button } from 'antd'
import { t } from '@/i18n'
import { RunBy, stringForRunBy } from '@/reducers/state'

export type ResourceNotLoadedProps = {
  name:     string;
  from:     RunBy;
  showList: Function;
}

export function ResourceNotLoaded (props: ResourceNotLoadedProps) {
  return (
    <div className="list-not-loaded">
      <p>{t('dashboard.startedBy')} {stringForRunBy(props.from)}.</p>
      <p>{t('dashboard.notLoaded', { name: props.name })}</p>
      <Button
        type="primary"
        onClick={props.showList as any}
      >
        {t('dashboard.loadNow')}
      </Button>
    </div>
  )
}
