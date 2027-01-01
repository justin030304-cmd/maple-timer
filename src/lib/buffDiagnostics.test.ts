import { describe, expect, it } from 'vitest'
import { createBuffRecorder } from './buffDiagnostics'
import type { BuffRecord } from './buffDiagnostics'
import type { BuffTarget } from './buffs'
import { loadSettings } from './settings'

function setup(startedAt = 0) {
  const events: BuffRecord[] = []
  const recorder = createBuffRecorder(event => events.push(event), startedAt)
  const data = new Uint8ClampedArray(80 * 80 * 4).fill(255)
  const sample = (at: number, seconds: number | null, target: BuffTarget = 'potion', rejected = false) => {
    recorder.observe({
      source: { width: 2560, height: 1440 }, analysis: { width: 1920, height: 1080 },
      frame: { width: 80, height: 80, data },
      match: { target, x: 13, y: 9, size: 32, score: 0.91 }, at,
      time: seconds === null ? null : {
        seconds, display: String(seconds), format: seconds >= 60 ? 'minutes-seconds' : 'seconds', score: .87,
      },
      rejected, whiteMinutes: false, warnBeforeSec: 10,
    })
  }
  return { events, recorder, sample, data }
}

describe('opt-in buff diagnostics', () => {
  it('requires explicit opt-in even with missing or malformed saved preferences', () => {
    for (const value of [undefined, null, 'true', 1, false, true]) {
      const getItem = () => JSON.stringify({ version: 1, settings: { recordBuffErrors: value } })
      expect(loadSettings({ getItem, setItem() {} }).recordBuffErrors).toBe(value === true)
    }
  })

  it('keeps the original 7 to 2 minute jump across a blank read and copies only the icon', () => {
    const { sample, events, data } = setup()
    data[(80 * 9 + 13) * 4] = 4
    data[(80 * 40 + 44) * 4 + 3] = 9
    sample(0, 432)
    data.fill(0)
    sample(800, null)
    sample(1600, 130)
    expect(events).toHaveLength(1)
    const { previous, current } = events[0].buffs[0]
    expect(events[0].reason).toBe('time-drop')
    expect(previous?.time?.seconds).toBe(432)
    expect(previous?.pixels.buffer.byteLength).toBe(32 * 32 * 4)
    expect(previous?.pixels[0]).toBe(4)
    expect(previous?.pixels.at(-1)).toBe(9)
    expect(current?.pixels.every(value => value === 0)).toBe(true)
    expect(current).toMatchObject({ source: { width: 2560 }, analysis: { width: 1920 }, time: { seconds: 130, score: .87 } })
  })

  it('distinguishes a minute-to-seconds misread from elapsed time or a normal countdown', () => {
    const { sample, events } = setup()
    sample(0, 63)
    sample(4000, 59)
    sample(4800, 58)
    sample(5600, 313)
    expect(events).toHaveLength(0)
    sample(6400, 12)
    sample(7200, 311)
    sample(8000, 10)
    sample(8800, 493, 'union-wealth')
    sample(9600, 12, 'union-wealth')
    expect(events.map(e => e.buffs[0].target)).toEqual(['potion', 'union-wealth'])
    sample(25_000, 5)
    expect(events).toHaveLength(2)
  })

  it('ignores samples before enabling and forgets old positions and long gaps', () => {
    const { recorder, events, sample } = setup(1000)
    sample(999, 492)
    sample(1000, 12)
    recorder.miss('potion', 1500)
    recorder.reset('potion')
    sample(2100, 10)
    recorder.miss('potion', 3000)
    sample(20_000, 59)
    expect(events).toEqual([])
    sample(20_800, 56, 'potion', true)
    expect(events[0].buffs[0].current?.time?.seconds).toBe(56)
  })

  it('groups actual alerts without throttling them, and keeps the last verified icon at removal', () => {
    const { recorder, events, sample } = setup()
    sample(0, 15)
    sample(0, 8, 'union-wealth')
    recorder.miss('potion', 800)
    recorder.miss('potion', 1050)
    sample(1300, 14)
    sample(1600, null, 'union-wealth')
    recorder.miss('union-wealth', 2000)
    recorder.alert(3000, [
      { target: 'union-wealth', warnBeforeSec: 0, ended: true },
      { target: 'potion', warnBeforeSec: 0, ended: false },
    ])
    expect(events.map(e => e.reason)).toEqual(['recovered', 'alert'])
    expect(events[0].buffs[0].missingMs).toBe(500)
    expect(events[1].buffs).toHaveLength(2)
    expect(events[1].buffs[0]).toMatchObject({ ended: true, missingMs: 1000, previous: { time: { seconds: 8 } }, current: { time: null } })
    expect(events[1].buffs[1].current?.time?.seconds).toBe(14)
  })
})
