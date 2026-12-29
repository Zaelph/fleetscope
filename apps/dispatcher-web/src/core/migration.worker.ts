// TypeScript | migration.worker.ts | batch execution isolated from React
import { MigrationLab, BATCH, TOTAL, type Report } from './migrationLab'
export type Command = 'start' | 'crash' | 'resume' | 'replay' | 'corrupt' | 'verify'
export type Progress = {
  phase: 'idle' | 'running' | 'rollback' | 'verifying' | 'done' | 'error'
  action: Command
  checkpoint: number
  batch: number
  inserted: number
  quarantined: number
  ignored: number
  dirty: boolean
  report?: Report
  error?: string
}
let lab: MigrationLab,
  cursor = 0,
  dirty = false,
  action: Command = 'start',
  running = false
function notify(phase: Progress['phase'], report?: Report, error?: string) {
  const message: Progress = {
    phase,
    action,
    batch: cursor,
    checkpoint: lab?.checkpoint ?? 0,
    inserted: lab?.inserted ?? 0,
    quarantined: lab?.quarantined ?? 0,
    ignored: lab?.ignored ?? 0,
    dirty,
    report,
    error,
  }
  self.postMessage(message)
}
function fail(e: unknown) {
  running = false
  notify('error', undefined, String(e))
}
function next() {
  try {
    if (cursor === TOTAL / BATCH) {
      notify('verifying')
      const report = lab.reconcile()
      running = false
      notify('done', report)
      return
    }
    if (!lab.batch(cursor, action === 'crash' && cursor === 4)) {
      running = false
      notify('rollback')
      return
    }
    cursor++
    notify('running')
    setTimeout(next, action === 'start' && cursor === 4 ? 1100 : 180)
  } catch (e) {
    fail(e)
  }
}
self.onmessage = ({ data }: MessageEvent<Command>) => {
  try {
    if (running) {
      if (data === 'crash' && action === 'start' && cursor <= 4) {
        action = 'crash'
        notify('running')
      }
      return
    }
    running = true
    action = data
    if (data === 'start' || data === 'crash') {
      lab = new MigrationLab()
      cursor = 0
      dirty = false
    }
    if (data === 'resume') cursor = lab.checkpoint / BATCH
    if (data === 'replay') {
      cursor = 0
      lab.replay()
    }
    if (data === 'corrupt' && !dirty) {
      lab.corrupt()
      dirty = true
    }
    next()
  } catch (e) {
    fail(e)
  }
}
