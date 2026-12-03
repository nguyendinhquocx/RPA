import React from 'react'
import { Button, Tag, message } from 'antd'
import csIpc from '@/common/ipc/ipc_cs'
import { t } from '@/i18n'
import { compatibilityState, compatibilityEnvironment, runCompatibilityCheck } from '@/services/visual_compatibility'
import { environmentKey, reportStatus, colorsCorrected, colorVerdict, worstPatch } from '@/services/visual_compatibility/analyze'

// autoRun: a token; each new value starts one check without a click (the
// self-test runner sets it). onResult gets the report or the error text.
export default function VisualCompatibility ({ config, onBusy, autoRun, onResult }: { config: any, onBusy: (busy: boolean) => void, autoRun?: string | null, onResult?: (r: { report?: any, error?: string }) => void }) {
  const [report, setReport] = React.useState<any>(null)
  const [scope, setScope] = React.useState('this machine')
  const [stale, setStale] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [loading, setLoading] = React.useState(true)
  const [progress, setProgress] = React.useState('')
  const [error, setError] = React.useState('')
  const controller = React.useRef<AbortController | null>(null)
  const refresh = async () => {
    try {
      const state = await compatibilityState()
      const environment = await compatibilityEnvironment(state)
      const reports = (state.reports || []).filter((r: any) => r.profileId === state.profileId)
      const last = reports[reports.length - 1] || null
      setReport(last); setStale(!!last && last.environmentKey !== environmentKey(environment))
      setScope(state.storage === 'machine' ? t('settings.vc.scopeMachine') : t('settings.vc.scopeProfile'))
    } catch (e: any) { setError(String(e?.message || e)) }
    finally { setLoading(false) }
  }
  React.useEffect(() => {
    refresh()
    const onFocus = () => { if (!controller.current) refresh() }
    window.addEventListener('focus', onFocus)
    return () => { controller.current?.abort(); window.removeEventListener('focus', onFocus) }
  }, [])
  const run = async () => {
    const c = new AbortController(); controller.current = c
    setBusy(true); onBusy(true); setError('')
    try { const r = await runCompatibilityCheck(config, c.signal, setProgress, () => c.abort()); setReport(r); setStale(false); onResult?.({ report: r }) }
    catch (e: any) { setError(String(e?.message || e)); onResult?.({ error: String(e?.message || e) }) }
    finally { controller.current = null; setBusy(false); onBusy(false); setProgress(''); refresh() }
  }
  const lastAuto = React.useRef<string | null>(null)
  React.useEffect(() => {
    if (!autoRun || loading || autoRun === lastAuto.current) return
    lastAuto.current = autoRun
    run()
  }, [autoRun, loading])
  const verdict = (value: string) => value === 'pass' ? t('settings.vc.vPassed') : value === 'corrected' ? t('settings.vc.vCorrected') : value === 'mismatch' ? t('settings.vc.vDiffers') : t('settings.vc.vNotChecked')
  // Status from the paths, not the saved word: a report saved before the
  // "Corrected" rule existed still says "Needs attention" for a colour-managed display.
  const status = report ? reportStatus(report.paths) : ''
  // Terra review (2026-12-04): reportStatus trả giá trị nội bộ EN — chỉ map khi HIỂN THỊ,
  // logic so sánh ('Checks passed') giữ nguyên làm mốc.
  const statusLabel = (s: string) => s === 'Checks passed' ? t('settings.vc.statusChecksPassed') : s === 'Needs attention' ? t('settings.vc.statusNeedsAttention') : s === 'Partly checked' ? t('settings.vc.statusPartlyChecked') : s === 'Not checked' ? t('settings.vc.statusNotChecked') : s
  const pathLabel = (p: any) => p.id === 'browser' ? t('settings.vc.pathBrowser') : p.id === 'browser-desktop' ? t('settings.vc.pathBrowserDesktop') : p.id === 'app-desktop' ? t('settings.vc.pathAppDesktop') : p.label
  const corrected = !!report && colorsCorrected(report.paths)
  return <section aria-label={t('settings.vc.sectionAria')} className="vc-section" style={{ marginTop: 24, padding: 16, borderRadius: 8 }}>
    <h4 style={{ marginTop: 0 }}>{t('settings.vc.title')}</h4>
    <p>{t('settings.vc.intro')}</p>
    <Button type="primary" onClick={run} loading={busy} disabled={loading} data-testid="check-visual-compatibility">{t('settings.vc.checkBtn')}</Button>
    {busy && <Button onClick={() => controller.current?.abort()} style={{ marginLeft: 8 }}>{t('common.cancel')}</Button>}
    <div role="status" aria-live="polite" style={{ marginTop: 10 }}>
      {busy ? progress : loading ? t('settings.vc.readingSaved') : report ? <><Tag color={stale ? 'orange' : status === 'Checks passed' ? 'green' : 'orange'}>{stale ? t('settings.vc.staleTag') : statusLabel(status)}</Tag>{t('settings.vc.lastChecked', { scope, time: new Date(report.checkedAt).toLocaleString() })}</> : t('settings.vc.notCheckedYet', { scope })}
    </div>
    {error && <p role="alert" className="settings-err" style={{ marginTop: 10 }}>{error}</p>}
    {report && <>
      <table style={{ width: '100%', marginTop: 12, textAlign: 'left' }}>
        <thead><tr><th>{t('settings.vc.thPath')}</th><th>{t('settings.vc.thColors')}</th><th>{t('settings.vc.thScaling')}</th></tr></thead>
        <tbody>{report.paths.map((p: any) => <tr key={p.id}><td style={{ padding: '6px 0' }}>{pathLabel(p)}</td><td>{verdict(colorVerdict(p, report.paths))}</td><td>{verdict(p.geometry?.status)}</td></tr>)}</tbody>
      </table>
      {corrected && <p style={{ marginTop: 6 }}>{t('settings.vc.correctedNote')}</p>}
      {report.paths.filter((p: any) => p.error).map((p: any) => <p key={p.id}><b>{pathLabel(p)}:</b> {p.error}</p>)}
      <details style={{ marginTop: 10 }}><summary>{t('settings.vc.detailsSummary')}</summary>
        {report.paths.filter((p: any) => p.geometry).map((p: any) => <div key={p.id} style={{ marginTop: 10 }}><b>{pathLabel(p)}</b><div>{t('settings.vc.detailScale', { sx: p.geometry.scaleX.toFixed(3), sy: p.geometry.scaleY.toFixed(3), expected: p.geometry.expectedScale.toFixed(3), maxError: p.color.maxError, tolerance: p.color.tolerance, worst: p.color.maxError > p.color.tolerance ? ': ' + worstPatch(p.color) : '' })}</div>{p.coordinates && <div>{t('settings.vc.detailCoords', { verdict: verdict(p.coordinates.status), errPx: p.coordinates.errorPx.toFixed(2) })}</div>}</div>)}
        <p>{t('settings.vc.detailNote')}</p>
        <Button size="small" onClick={async () => {
          const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }))
          try { await csIpc.ask('PANEL_DOWNLOAD_URL', { url, filename: 'uivision-visual-compatibility.json' }); message.success(t('settings.vc.resultsSaved')) }
          catch (e: any) { message.error(String(e?.message || e)) }
          finally { URL.revokeObjectURL(url) }
        }}>{t('settings.vc.saveResults')}</Button>
        <Button size="small" style={{ marginLeft: 8 }} onClick={() => navigator.clipboard.writeText(JSON.stringify(report, null, 2)).then(() => message.success(t('settings.vc.resultsCopied')), e => message.error(String(e)))}>{t('settings.vc.copyResults')}</Button>
      </details>
      <p style={{ marginTop: 10, marginBottom: 0 }}>{t('settings.vc.finalNoteA')}{report.file ? t('settings.vc.finalNoteB', { file: report.file }) : ''}{t('settings.vc.finalNoteC')}</p>
    </>}
  </section>
}
