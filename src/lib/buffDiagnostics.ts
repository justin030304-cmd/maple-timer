import type { PixelFrame } from './analysis'
import type { BuffMatch, BuffTarget, BuffTimeReading } from './buffs'
import type { FrameSize } from './searchFrame'

export const BUFF_RECORD_LIMIT = 30
const RECENT_MS = 10_000
const REPEAT_MS = 5_000

interface Sample {
  at: number
  source: FrameSize
  analysis: FrameSize
  iconSize: number
  iconScore: number
  time: BuffTimeReading | null
  whiteMinutes: boolean
  pixels: Uint8ClampedArray<ArrayBuffer>
}

interface Evidence {
  target: BuffTarget
  previous: Sample | null
  current: Sample | null
  missingMs: number | null
  warnBeforeSec: number
  ended: boolean
}

export interface BuffRecord {
  at: number
  reason: 'time-drop' | 'recovered' | 'alert'
  buffs: Evidence[]
}

interface Recent {
  current: Sample
  previous: Sample | null
  missingSince?: number
  lastDrop?: number
  lastRecovery?: number
}

interface Observation {
  at: number
  source: FrameSize
  analysis: FrameSize
  match: BuffMatch
  frame: PixelFrame
  time: BuffTimeReading | null
  whiteMinutes: boolean
  rejected: boolean
  warnBeforeSec: number
}

// Never retain a view into a capture buffer. Even a tiny subarray can keep the
// full search frame alive and cause IndexedDB to persist the entire buffer.
function copyIcon(frame: PixelFrame, { x, y, size }: BuffMatch) {
  if (![x, y, size].every(Number.isInteger) || size < 1 || size > 64 ||
      x < 0 || y < 0 || x + size > frame.width || y + size > frame.height) return null
  const row = size * 4
  const pixels = new Uint8ClampedArray(row * size)
  for (let i = 0; i < size; i++) {
    const offset = ((y + i) * frame.width + x) * 4
    pixels.set(frame.data.subarray(offset, offset + row), i * row)
  }
  return pixels
}

/** One recorder per opt-in capture session. Never drives the countdown or its alarms. */
export function createBuffRecorder(save: (record: BuffRecord) => void, startedAt = Date.now()) {
  const recent = new Map<BuffTarget, Recent>()
  return {
    reset(target: BuffTarget) { recent.delete(target) },

    miss(target: BuffTarget, at: number) {
      const state = recent.get(target)
      if (state) state.missingSince ??= at
    },

    observe({ at, source, analysis, match, frame, time, whiteMinutes, rejected, warnBeforeSec }: Observation) {
      if (at < startedAt) return
      const { target } = match
      const pixels = copyIcon(frame, match)
      if (!pixels) return
      const current = { at, source, analysis, iconSize: match.size, iconScore: match.score, time, whiteMinutes, pixels }
      const old = recent.get(target)
      if (!old || at < old.current.at || at - old.current.at > RECENT_MS) {
        recent.set(target, { current, previous: null })
        return
      }

      // Keep the most recent readable value across brief unreadable labels.
      const last = old.current.time ? old.current : old.previous ?? old.current
      const previous = at - last.at <= RECENT_MS ? last : old.current
      const state = { ...old, previous, current, missingSince: undefined }
      recent.set(target, state)
      const missingMs = old.missingSince === undefined ? null : at - old.missingSince
      const drop = time && previous.time && previous.time.seconds - time.seconds - (at - previous.at) / 1000 >= 5
      let reason: BuffRecord['reason']
      if ((drop || rejected) && at - (old.lastDrop ?? -Infinity) >= REPEAT_MS) {
        reason = 'time-drop'
        state.lastDrop = at
      } else if (missingMs !== null && at - (old.lastRecovery ?? -Infinity) >= REPEAT_MS) {
        reason = 'recovered'
        state.lastRecovery = at
      } else return
      save({ at, reason, buffs: [{ target, previous, current, missingMs, warnBeforeSec, ended: false }] })
    },

    // Capture the group actually delivered, including a possible zero-second
    // Union disappearance. Never copy the empty slot after the icon is gone.
    alert(at: number, group: Pick<Evidence, 'target' | 'warnBeforeSec' | 'ended'>[]) {
      const buffs = group.map(item => {
        const state = recent.get(item.target)
        const missingMs = state?.missingSince === undefined ? null : at - state.missingSince
        return { ...item, previous: state?.previous ?? null, current: state?.current ?? null, missingMs }
      })
      save({ at, reason: 'alert', buffs })
    },
  }
}

export type BuffRecorder = ReturnType<typeof createBuffRecorder>
