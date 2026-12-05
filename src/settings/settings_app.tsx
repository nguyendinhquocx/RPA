// Settings page shell: sticky left nav + one section at a time, driven by
// the location hash (#ai, #ocr, ...) so every section is deep-linkable and
// openSettings('ai') from any extension page lands on the right section.
import React from 'react'
import Ext from '@/common/web_extension'
import { t } from '@/i18n'

import PrivacyTab from './tabs/privacy'
import GeneralTab from './tabs/general'
import AITab from './tabs/ai'
import OcrTab from './tabs/ocr'
import VisionTab from './tabs/vision'
import XModules2Tab from './tabs/xmodules2'
import DesktopAppTab from './tabs/desktop_app'
import BackupTab from './tabs/backup'
import ApiTab from './tabs/api'
import ReplayTab from './tabs/replay'
import ProxyTab from './tabs/proxy'
import SecurityTab from './tabs/security'
import DocsTab from './tabs/docs'

type Section = {
  key: string
  label: string
  // a plain sentence, or JSX when part of it is a link
  hint: React.ReactNode
  component: React.ComponentType<any>
}

type NavGroup = {
  title: string | null
  // group header icon (the robot logo, same as the manifest icon)
  icon?: string
  sections: Section[]
}

const NAV_GROUPS: NavGroup[] = [
  {
    title: null,
    sections: [
      { key: 'general', label: t('settings.nav.general'), hint: t('settings.nav.generalHint'), component: GeneralTab },
      { key: 'ai', label: t('settings.nav.ai'), hint: t('settings.nav.aiHint'), component: AITab },
      { key: 'ocr', label: t('settings.nav.ocr'), hint: t('settings.nav.ocrHint'), component: OcrTab },
      { key: 'vision', label: t('settings.nav.vision'), hint: t('settings.nav.visionHint'), component: VisionTab },
      { key: 'backup', label: t('settings.nav.backup'), hint: t('settings.nav.backupHint'), component: BackupTab }
    ]
  },
  {
    // OPEN-ISSUES 39: one header for the desktop side — the native module
    // (setup, permissions, self-tests) and the helper app (Ui.Vision for
    // Desktop) that runs macros without a browser. Same keys as before, so
    // openSettings('desktop-automation') / ('desktop-app') and old links work.
    title: t('settings.nav.groupDesktop'),
    icon: 'logo128.png',
    sections: [
      { key: 'desktop-automation', label: t('settings.nav.setup'), hint: t('settings.nav.setupHint'), component: XModules2Tab },
      {
        key: 'desktop-app',
        label: t('settings.nav.desktopApp'),
        hint: (
          <>
            <a href="https://go.ui.vision/?help=extension-settings-desktop-app" target="_blank" rel="noopener noreferrer">{t('settings.nav.desktopAppLink')}</a>
            {t('settings.nav.desktopAppHint')}
          </>
        ),
        component: DesktopAppTab
      }
    ]
  },
  {
    title: t('settings.nav.groupAdvanced'),
    sections: [
      { key: 'replay', label: t('settings.nav.replay'), hint: t('settings.nav.replayHint'), component: ReplayTab },
      { key: 'proxy', label: t('settings.nav.proxy'), hint: t('settings.nav.proxyHint'), component: ProxyTab },
      { key: 'security', label: t('settings.nav.security'), hint: t('settings.nav.securityHint'), component: SecurityTab },
      { key: 'api', label: t('settings.nav.api'), hint: t('settings.nav.apiHint'), component: ApiTab },
      { key: 'privacy', label: t('settings.nav.privacy'), hint: t('settings.nav.privacyHint'), component: PrivacyTab }
    ]
  },
  {
    // SPEC-2026-12-05-rpa-settings-docs-tab: the user guide lives in its own
    // trailing group (no header) so the docs entry is always the LAST item in
    // the sidebar, after NÂNG CAO. Deep-linkable via #docs.
    title: null,
    sections: [
      { key: 'docs', label: t('settings.nav.docs'), hint: t('settings.nav.docsHint'), component: DocsTab }
    ]
  }
]

const ALL_SECTIONS: Section[] = NAV_GROUPS.reduce(
  (acc: Section[], g) => acc.concat(g.sections),
  []
)

const DEFAULT_SECTION = 'general'

// Old anchors keep working after a section is renamed or removed (docs,
// forum links). #xmodules was the classic-XModules tab, retired in 10.0.151.
const LEGACY_SECTION_KEYS: Record<string, string> = {
  xmodules2: 'desktop-automation',
  xmodules: 'desktop-automation'
}

const sectionFromHash = (): string => {
  // '#section?key=value' — the query part carries automation parameters
  // (run_selftest over the MCP bridge), the section key is what precedes it
  const raw = (window.location.hash || '').replace(/^#/, '').split('?')[0]
  const key = LEGACY_SECTION_KEYS[raw] || raw
  return ALL_SECTIONS.some(s => s.key === key) ? key : DEFAULT_SECTION
}

type SettingsAppState = {
  active: string
}

export default class SettingsApp extends React.Component<{}, SettingsAppState> {
  state: SettingsAppState = {
    active: sectionFromHash()
  }

  onHashChange = () => {
    this.setState({ active: sectionFromHash() })
  }

  componentDidMount () {
    window.addEventListener('hashchange', this.onHashChange)
  }

  componentWillUnmount () {
    window.removeEventListener('hashchange', this.onHashChange)
  }

  select = (key: string) => {
    // hash drives the state via the hashchange listener
    window.location.hash = key
  }

  render () {
    const active = ALL_SECTIONS.find(s => s.key === this.state.active) || ALL_SECTIONS[0]
    const ActiveComponent = active.component

    return (
      <div className="settings-page">
        <aside className="settings-nav">
          <div className="settings-brand">
            {/* robot logo — same file the manifest icon uses (logo128.png),
                replacing the old Ui.Vision "U" (owner request 2026-12-04) */}
            <img src="logo128.png" alt="" onError={(e: any) => { e.target.style.display = 'none' }} />
            <div className="settings-brand-text">
              <div className="settings-brand-title">{t('settings.brand')}</div>
            </div>
          </div>

          {NAV_GROUPS.map((group, i) => (
            <div className="settings-nav-group" key={i}>
              {group.title ? (
                <div className={'settings-nav-group-title' + (group.icon ? ' with-icon' : '')}>
                  {group.icon ? <img src={group.icon} alt="" onError={(e: any) => { e.target.style.display = 'none' }} /> : null}
                  {group.title}
                </div>
              ) : null}
              {group.sections.map(s => (
                <a
                  key={s.key}
                  href={'#' + s.key}
                  className={'settings-nav-item' + (s.key === active.key ? ' active' : '')}
                  onClick={(e) => {
                    e.preventDefault()
                    this.select(s.key)
                  }}
                >
                  {s.label}
                </a>
              ))}
            </div>
          ))}
        </aside>

        <main className="settings-content">
          <div className="settings-section">
            <h1 className="settings-section-title">{active.label}</h1>
            <p className="settings-section-hint">{active.hint}</p>
            <ActiveComponent />
          </div>
        </main>
      </div>
    )
  }
}
