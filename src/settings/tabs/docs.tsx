// Docs tab — the Vietnamese user guide rendered from docs_content.ts (pure
// data). The in-page mini nav is BUTTONS calling scrollIntoView(): anchor
// hrefs would mutate the hash and the settings shell would treat it as a tab
// switch (every hash before '?' is a section key, unknown keys fall back to
// 'general'). All visible strings come from the data file or vi.js — the
// i18n audit scanner flags raw literals inside JSX.
import React from 'react'
import { t } from '@/i18n'

import { DOC_SECTIONS, DocBlock } from './docs_content'
import { TOOL_CATALOG, ToolCatalogEntry } from '@/services/mcp_bridge/tool_catalog'

// group the tool catalog preserving first-appearance order of groups
type ToolGroup = { name: string; tools: ToolCatalogEntry[] }

const TOOL_GROUPS: ToolGroup[] = TOOL_CATALOG.reduce((acc: ToolGroup[], tool) => {
  const existing = acc.find(g => g.name === tool.group)
  if (existing) existing.tools.push(tool)
  else acc.push({ name: tool.group, tools: [tool] })
  return acc
}, [])

const ToolTable: React.ComponentType = () => (
  <div className="docs-tools">
    {TOOL_GROUPS.map(g => (
      <div key={g.name} className="docs-tools-group">
        <div className="docs-tools-group-name">{g.name}</div>
        <table className="docs-tools-table">
          <tbody>
            {g.tools.map(tool => (
              <tr key={tool.name}>
                <td className="docs-tools-name">{tool.name}{tool.aliasOf ? <span className="docs-tools-alias"> → {tool.aliasOf}</span> : null}</td>
                <td className="docs-tools-desc">{tool.desc_vi}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    ))}
  </div>
)

const renderBlock = (block: DocBlock, idx: number) => {
  switch (block.t) {
    case 'h':
      return <h3 key={idx} className="docs-h3">{block.heading}</h3>
    case 'p':
      return <p key={idx}>{block.text}</p>
    case 'ul':
      return <ul key={idx}>{block.bullets.map((b, i) => <li key={i}>{b}</li>)}</ul>
    case 'ol':
      return <ol key={idx}>{block.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
    case 'code':
      return <pre key={idx} className="docs-code">{block.codeText}</pre>
    case 'note':
      return <div key={idx} className="docs-note">{block.noteText}</div>
    case 'link':
      return (
        <p key={idx}>
          <a href={block.url} target="_blank" rel="noopener noreferrer">{block.text}</a>
        </p>
      )
    case 'tools':
      return <ToolTable key={idx} />
    default:
      return null
  }
}

export default class DocsTab extends React.Component {
  scrollTo = (sectionId: string) => {
    const el = document.getElementById('docs-' + sectionId)
    if (!el) return
    // the mini nav wraps to 2+ rows on narrow windows — measure it instead of
    // trusting a fixed scroll-margin (reviewer F3 2026-12-05). NOTE: instant
    // scroll on purpose — behavior:'smooth' never completes when the browser
    // window is unfocused/CDP-attached (UAT probe 2026-12-05: smooth hung the
    // evaluate and scrolled 0px; instant lands exactly on the margin).
    const nav = el.closest('.docs-tab')?.querySelector('.docs-nav-mini') as HTMLElement | null
    if (nav) el.style.scrollMarginTop = `${Math.round(nav.getBoundingClientRect().height) + 12}px`
    el.scrollIntoView({ block: 'start' })
  }

  render () {
    return (
      <div className="docs-tab">
        <nav className="docs-nav-mini">
          {DOC_SECTIONS.map(s => (
            <button
              key={s.sectionId}
              type="button"
              className="docs-nav-mini-item"
              onClick={() => this.scrollTo(s.sectionId)}
            >
              {s.heading}
            </button>
          ))}
        </nav>

        {DOC_SECTIONS.map(s => (
          <section key={s.sectionId} id={'docs-' + s.sectionId} className="docs-section">
            <h2 className="docs-heading">{s.heading}</h2>
            {s.blocks.map((b, i) => renderBlock(b, i))}
            <div className="docs-sync">
              {t('settings.docs.syncWithPrefix')}
              {' '}
              {s.syncWith.join(', ')}
            </div>
          </section>
        ))}
      </div>
    )
  }
}
