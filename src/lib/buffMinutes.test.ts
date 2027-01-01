import { describe, expect, it } from 'vitest'
import { advanceBuffClock, clusterBuffAlerts, emptyBuffClock, recognizeBuffTime } from './buffs'
import { BUFF_DIGIT_MODEL } from './buffDigitModel'

// Synthetic 32 px overlays. The same seconds are deliberately paired with
// both minute shapes so a blanket ban on zero-minute labels cannot pass.
function smallLabel(minutes: '6' | '0' | 'hidden' | 'none') {
  const width = 40
  const data = new Uint8ClampedArray(width * width * 4)
  function draw(x: number, rows: string[]) {
    rows.forEach((row, y) => {
      for (let i = 0; i < row.length; i++) {
        if (row[i] === '#') data.set([255, 237, 25, 255], ((15 + y) * width + 4 + x + i) * 4)
      }
    })
  }
  const zero = ['.####.', '##..##', '##..##', '##..##', '##..##', '##..##', '##..##', '##..##', '.####.']
  const six =  ['.#####', '##....', '##....', '##....', '######', '##..##', '##..##', '##..##', '.####.']
  if (minutes === '6' || minutes === '0') {
    draw(2, minutes === '6' ? six : zero)
    draw(10, ['..', '..', '##', '##', '..', '..', '##', '##', '..'])
  }
  const left = minutes === 'none' ? 9 : 14
  draw(left, ['#####', '....#', '....#', '...##', '...#.', '..##.', '.##..', '##...', '#####'])
  draw(left + 7, zero)
  return { width, height: width, data }
}

describe('minute labels and the last-minute transition', () => {
  for (const target of ['union-wealth', 'potion'] as const) {
    const slot = { x: 4, y: 4, size: 32, target }
    it(`distinguishes 6:20 from 0:20 on a small ${target} label`, () => {
      expect(recognizeBuffTime(smallLabel('6'), slot, BUFF_DIGIT_MODEL)?.seconds).toBe(380)
      expect(recognizeBuffTime(smallLabel('0'), slot, BUFF_DIGIT_MODEL)?.seconds).toBe(20)
    })

    it(`never starts ${target} on a right-aligned suffix even without a prior reading`, () => {
      expect(recognizeBuffTime(smallLabel('hidden'), slot, BUFF_DIGIT_MODEL)).toBeNull()
      expect(recognizeBuffTime(smallLabel('none'), slot, BUFF_DIGIT_MODEL)?.seconds).toBe(20)
    })
  }

  it('blocks a run of coherent but premature seconds, including zero, across missing samples', () => {
    let clock = advanceBuffClock(emptyBuffClock(), 402, 0)
    clock = advanceBuffClock(clock, 401, 1000)
    for (let t = 2; t <= 42; t++) {
      clock = advanceBuffClock(clock, t === 6 ? null : 42 - t, t * 1000)
      expect(clock).toMatchObject({ valid: false, expiresAt: null, pendingEnd: null, drops: 0, cycle: 0 })
      if (t !== 6) expect(clock.error).toContain('알림 보류')
    }
    expect(advanceBuffClock(clock, 359, 43000).error).toBeNull()
  })

  it('rejects 7 → 2 minutes without moving the reference or extending it on bad reads', () => {
    let clock = advanceBuffClock(emptyBuffClock(), 432, 0)
    clock = advanceBuffClock(clock, 131, 800)
    expect(clock.error).toContain('다시 확인')
    expect(clock.minute?.seconds).toBe(432)
    expect(advanceBuffClock(clock, 430, 1600).error).toBeNull()
    expect(advanceBuffClock(clock, 45, 11000).pendingEnd).toBe(56000)
  })

  it('accepts a real minute boundary despite missed frames and sends one seven-second warning', () => {
    let clock = advanceBuffClock(emptyBuffClock(), 63, 0)
    clock = advanceBuffClock(clock, 62, 1000)
    clock = advanceBuffClock(clock, null, 2000)
    const sent = new Set<string>()
    const warnings: number[] = []
    for (let seconds = 59; seconds >= 0; seconds--) {
      const now = (63 - seconds) * 1000
      clock = advanceBuffClock(clock, seconds, now)
      expect(clock.valid).toBe(seconds <= 57)
      if (clock.valid) {
        const items = [{ id: 'union', name: 'union', cycle: clock.cycle, expiresAt: clock.expiresAt!, warnBeforeSec: 7 }]
        if (clusterBuffAlerts(items, now, sent).length) warnings.push(seconds)
      }
    }
    expect(warnings).toEqual([7])
  })

  it('recovers an established seconds clock from one high outlier but guards a confirmed renewal', () => {
    let clock = emptyBuffClock()
    for (const seconds of [15, 14, 13, 372]) clock = advanceBuffClock(clock, seconds, (15 - seconds % 60) * 1000)
    const renewed = advanceBuffClock(clock, 371, 4000)
    expect(advanceBuffClock(renewed, 10, 5000).error).toContain('알림 보류')
    for (const seconds of [11, 10, 9]) clock = advanceBuffClock(clock, seconds, (15 - seconds) * 1000)
    expect(clock).toMatchObject({ valid: true, cycle: 1, expiresAt: 15000 })
  })
})
