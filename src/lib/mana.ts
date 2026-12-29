import type { PixelFrame } from './analysis'
import type { MonitorRuntime } from '../types'

/** The user draws a box around one horizontal gauge, including the empty end. */
export function isManaBarSize(width: number, height: number) {
  return width >= 24 && width <= 1600 && height >= 3 && height <= 160 && width >= height * 2
}

/** Return a pixel position, not an estimate of the character's numeric MP.
 * Find a supported right edge across several scan lines. Gaps inside the
 * bar are common where white numerals and their outlines cover the fill. */
export function readManaEdge({ data, width, height }: PixelFrame): number | null {
  if (!isManaBarSize(width, height) || data.length !== width * height * 4) return null
  const gap = Math.max(3, Math.min(12, Math.round(width * .04)))
  const ends: number[] = []
  for (let y = 0; y < height; y++) {
    let start = -1, end = -1, blue = 0, run = 0
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const r = data[i], g = data[i + 1], b = data[i + 2]
      if (b < 105 || b < r + 42 || b < g - 5 || g < r - 35) {
        run = 0
        if (end >= 0 && x - end > gap) break
        continue
      }
      run++
      if (run < 2) continue
      if (start < 0) start = x - 1
      end = x
      blue += run === 2 ? 2 : 1
    }
    if (start < 0 || start > width * .25 || blue < 5 || blue < (end - start + 1) * .5) continue
    ends.push(end + 1)
  }
  const minRows = Math.max(2, Math.ceil(height * .14))
  if (ends.length < minRows) return null
  ends.sort((a, b) => a - b)
  const edge = ends[Math.floor((ends.length - 1) * .65)]
  return ends.filter(end => Math.abs(end - edge) <= 2).length >= minRows ? edge : null
}

export interface ManaState {
  edge: number | null
  pending: { edge: number; count: number; at: number } | null
  lastReadAt: number | null
  idleSince: number | null
  lastSpentAt: number | null
  error?: string
}

export const emptyMana: ManaState = {
  edge: null, pending: null, lastReadAt: null, idleSince: null, lastSpentAt: null,
}
const maxGapMs = 3000

/** A missing bar cannot establish zero MP. After a gap, start a new observation
 * window while preserving the last confirmed spend for alert deduplication. */
export function advanceMana(previous: ManaState, edge: number | null, now: number): ManaState {
  if (edge === null) return {
    ...emptyMana, lastSpentAt: previous.lastSpentAt,
    error: '파란 MP 바를 확인할 수 없어 알림을 보류합니다. 선택한 영역을 확인해 주세요.',
  }
  if (previous.edge === null || previous.lastReadAt === null || now - previous.lastReadAt > maxGapMs) {
    return { ...emptyMana, edge, lastReadAt: now, lastSpentAt: previous.lastSpentAt }
  }
  const next = { ...previous, lastReadAt: now, idleSince: previous.idleSince ?? now }
  if (previous.idleSince === null) return { ...next, edge }
  if (edge === previous.edge) return { ...next, pending: null }

  // Confirm both directions so a single bright frame cannot cause a false
  // drop on the following frame. Require extra evidence for a one-pixel step.
  const down = edge < previous.edge
  const pending = previous.pending
  if (!pending || (pending.edge < previous.edge) !== down) {
    return { ...next, pending: { edge, count: 1, at: now } }
  }
  const confirmed = down ? Math.max(pending.edge, edge) : Math.min(pending.edge, edge)
  if (pending.count < 2 && Math.abs(confirmed - previous.edge) === 1) {
    return { ...next, pending: { ...pending, edge, count: 2 } }
  }
  return {
    ...next, edge: confirmed, pending: null,
    idleSince: down ? pending.at : next.idleSince,
    lastSpentAt: down ? pending.at : previous.lastSpentAt,
  }
}

export function manaRuntime(state: ManaState, now: number, idleSec: number): MonitorRuntime {
  const base = { remainingSec: idleSec, lastEventAt: state.lastSpentAt }
  if (state.error) return { ...base, status: 'error', detail: state.error }
  if (state.lastReadAt !== null && now - state.lastReadAt > maxGapMs) {
    return { ...base, status: 'error', detail: '새 화면이 들어오지 않아 MP 알림을 보류합니다.' }
  }
  if (state.idleSince === null || state.lastReadAt === null || state.edge === null) {
    return { ...base, status: 'waiting', detail: '파란 MP 바를 확인하고 있어요.' }
  }
  const deadline = state.idleSince + idleSec * 1000
  const pendingDrop = state.pending !== null && state.pending.edge < state.edge
  // Require a fresh frame at or after the deadline, including in background tabs.
  const expired = !pendingDrop && state.lastReadAt >= deadline
  return {
    ...base,
    remainingSec: Math.max(0, (deadline - Math.max(now, state.lastReadAt)) / 1000),
    status: expired ? 'expired' : 'running',
    detail: expired ? '설정한 시간 동안 MP 소모가 없었습니다.' : pendingDrop ? 'MP 감소를 확인하고 있어요.' : 'MP 소모를 감시하고 있어요.',
  }
}
