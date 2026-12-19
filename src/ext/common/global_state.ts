import Ext from '@/common/web_extension'
import * as C from '@/common/constant'

export type ExtensionState = {
  status: string;
  pullback: boolean;
  heartBeatSecret: number;
  disableHeartBeat: boolean;
  pendingPlayingTab: boolean;
  xClickNeedCalibrationInfo: any;
  lastCsIpcSecret: string | null;
  timerSecret?: number;
  closingAllWindows: boolean;
  tabIds: {
    lastActivated: number[];
    lastInspect: number | null;
    lastRecord: number | null;
    toInspect: number | null;
    firstRecord: number | null;
    toRecord: number | null;
    lastPlay: number | null;
    firstPlay: number | null;
    toPlay: number | null;
    // tab the PLAYER itself opened for playback — reuse requires this
    // provenance so a legacy persisted toPlay (old active-tab retargeting)
    // can never be mistaken for the dedicated play tab
    ownedPlayTabId: number | null;
    panel: number | null;
    lastPanelWindow: number | null;
  };
}

const defaultState: ExtensionState = {
  status: C.APP_STATUS.NORMAL,
  tabIds: {
    lastActivated: [],
    lastInspect: null,
    lastRecord: null,
    toInspect: null,
    firstRecord: null,
    toRecord: null,
    lastPlay: null,
    firstPlay: null,
    toPlay: null,
    ownedPlayTabId: null,
    panel: null,
    lastPanelWindow: null
  },
  pullback: false,
  // Note: heartBeatSecret = -1, means no heart beat available, and panel should not retry on heart beat lost
  heartBeatSecret: 0,
  // Note: disableHeartBeat = true, `checkHeartBeat` will stop working, it's useful for cases like close current tab
  disableHeartBeat: false,
  // Note: pendingPlayingTab = true, tells `getPlayTab` to wait until the current tab is closed and another tab is focused on
  pendingPlayingTab: false,
  xClickNeedCalibrationInfo: null,
  lastCsIpcSecret: null,
  closingAllWindows: false
}

function sessionArea (): any {
  const area = (Ext as any)?.storage?.session
  if (!area || typeof area.get !== 'function' || typeof area.set !== 'function') throw new Error('session-storage-unavailable')
  return area
}

async function readState (): Promise<ExtensionState> {
  const value = await sessionArea().get(C.STATE_STORAGE_KEY)
  const state = value && value[C.STATE_STORAGE_KEY]
  if (state === undefined) return JSON.parse(JSON.stringify(defaultState))
  if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('invalid-background-state')
  return state
}

function withStateLock<T> (action: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' && navigator.locks
  if (!locks || typeof locks.request !== 'function') return Promise.reject(new Error('unsupported-lock'))
  return locks.request('uivision:rpa:background-state:v1', { mode: 'exclusive' }, action)
}

export async function getState (optionalKey?: string): Promise<any> {
  const state: any = await readState()
  return typeof optionalKey === 'string' ? state[optionalKey] : state
}

export function updateState (updateFunc: Partial<ExtensionState> | ((state: ExtensionState) => ExtensionState)): Promise<void> {
  const fn = typeof updateFunc === 'function' ? updateFunc : (state: ExtensionState) => ({ ...state, ...updateFunc })
  return withStateLock(async () => {
    const state = await readState()
    const result = fn(state)
    if (!result || typeof result !== 'object' || Array.isArray(result) || typeof (result as any).then === 'function') throw new Error('invalid-background-state-update')
    await sessionArea().set({ [C.STATE_STORAGE_KEY]: result })
  })
}

function normalizedCalibration (value: any): number {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return 6
  const number = Number(value)
  return Number.isFinite(number) && number > 0 && number <= 1000 ? number : 6
}

// Only narrowly scoped, sender-checked operations are available to content
// scripts. They never receive the complete trusted-only session state.
export async function handleContentStateRequest (request: any, sender: any): Promise<any> {
  if (!request || typeof request !== 'object' || Object.keys(request).length !== 1 ||
      !['RPA_OCR_CONTEXT_GET', 'RPA_RELATIVE_CLICK_CLAIM'].includes(request.type) ||
      !sender || sender.id !== Ext.runtime.id || !sender.tab || !Number.isInteger(sender.tab.id) ||
      !Number.isInteger(sender.frameId) || sender.frameId < 0) return { ok: false, code: 'forbidden' }
  if (request.type === 'RPA_OCR_CONTEXT_GET') {
    const state: any = await readState()
    return { ok: true, calibration: normalizedCalibration(state.ocrCalibration) }
  }
  return withStateLock(async () => {
    const state: any = await readState()
    const ids = state.tabIds || {}
    const allowedTab = sender.tab.id === ids.toPlay || sender.tab.id === ids.ownedPlayTabId
    const matched = allowedTab && state.status !== C.APP_STATUS.NORMAL && state.curent_cmd === 'XClickTextRelative'
    if (matched) {
      await sessionArea().set({ [C.STATE_STORAGE_KEY]: { ...state, curent_cmd: '' } })
    }
    return { ok: true, matched: !!matched }
  })
}

// Trusted extension pages read session directly; content scripts use the
// narrow background RPC, keeping storage.session's default access level.
export async function getOcrCalibration (): Promise<number> {
  const trusted = typeof location === 'undefined' || /^(chrome-extension:|moz-extension:)$/.test(location.protocol)
  if (trusted) {
    const state: any = await readState()
    return normalizedCalibration(state.ocrCalibration)
  }
  const result: any = await Ext.runtime.sendMessage({ type: 'RPA_OCR_CONTEXT_GET' })
  if (!result || result.ok !== true || typeof result.calibration !== 'number' || !Number.isFinite(result.calibration) || result.calibration <= 0 || result.calibration > 1000) throw new Error('ocr-context-unavailable')
  return result.calibration
}
