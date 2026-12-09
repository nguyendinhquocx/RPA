export type CallbackTerminalKind = 'done' | 'error' | 'stopped'

export interface CallbackRunEntry {
  runId: string
  terminal: CallbackTerminalKind | null
  saveFailed: boolean
  awaitSave: boolean
  saveObserved: boolean
}

// Pure per-run state machine: callback identity belongs to the UI run, while
// persistence may settle before or after terminal. takeReady() removes exactly
// once; callers own only the side effect (summarize + emit).
export class CallbackRunTracker {
  private entries = new Map<number, CallbackRunEntry>()

  track(runSeq: number, runId: string): void {
    this.entries.set(runSeq, { runId, terminal: null, saveFailed: false, awaitSave: false, saveObserved: false })
  }

  markTerminal(runSeq: number, kind: CallbackTerminalKind, awaitSave: boolean): CallbackRunEntry | null {
    const entry = this.entries.get(runSeq)
    if (!entry || entry.terminal) return null
    entry.terminal = kind
    // Save may have won the race before .then/.catch marks terminal.
    entry.awaitSave = awaitSave && !entry.saveObserved
    return entry.awaitSave ? null : this.takeReady(runSeq)
  }

  observeSave(runSeq: number, ok: boolean): CallbackRunEntry | null {
    const entry = this.entries.get(runSeq)
    if (!entry) return null
    entry.saveObserved = true
    if (!ok) entry.saveFailed = true
    if (!entry.terminal || !entry.awaitSave) return null
    entry.awaitSave = false
    return this.takeReady(runSeq)
  }

  has(runSeq: number): boolean {
    return this.entries.has(runSeq)
  }

  private takeReady(runSeq: number): CallbackRunEntry | null {
    const entry = this.entries.get(runSeq)
    if (!entry || !entry.terminal || entry.awaitSave) return null
    this.entries.delete(runSeq)
    return { ...entry }
  }
}
