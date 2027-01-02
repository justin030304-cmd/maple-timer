import { describe, expect, it } from 'vitest'
import { BUFF_DIGIT_MODEL } from './buffDigitModel'
import { advanceBuffClock, clusterBuffAlerts, emptyBuffClock, recognizeBuffTime } from './buffs'

// Synthetic nine-row text. Vary the top and bottom edges independently of
// the recognition templates so these tests also exercise threshold voting.
const glyphs = {
  '0': ['######', '##..##', '##..##', '##..##', '##..##', '##..##', '##..##', '##..##', '.####.'],
  '1': ['..##', '.###', '..##', '..##', '..##', '..##', '..##', '..##', '..##'],
  '3': ['#####', '...##', '...##', '.#.##', '#####', '...##', '...##', '#####', '####.'],
  '4': ['...##.', '..###.', '..###.', '.####.', '##.##.', '##.##.', '######', '...##.', '...##.'],
  '8': ['######', '##..##', '##..##', '######', '.####.', '##..##', '##..##', '##..##', '.####.'],
  '9': ['.#####', '##..##', '##..##', '##..##', '######', '....##', '....##', '...###', '#####.'],
  ':': ['..', '..', '##', '##', '..', '..', '##', '##', '..'],
  rim: ['##', '##', '.#', '.#', '.#', '.#', '.#', '.#', '.#'],
}

function read(...parts: [number, keyof typeof glyphs][]) {
  const data = new Uint8ClampedArray(40 * 40 * 4)
  for (const [x, glyph] of parts) {
    const color = glyph === 'rim' ? [130, 120, 20, 255] : [255, 245, 20, 255]
    glyphs[glyph].forEach((row, y) => {
      for (let i = 0; i < row.length; i++) {
        if (row[i] === '#') data.set(color, ((15 + y) * 40 + 4 + x + i) * 4)
      }
    })
  }
  const slot = { x: 4, y: 4, size: 32, target: 'union-wealth' as const }
  return recognizeBuffTime({ width: 40, height: 40, data }, slot, BUFF_DIGIT_MODEL)?.display
}

describe('small Union clocks', () => {
  it('keeps a faint rim out of a single 9 without losing a real 19', () => {
    expect(read([1, 'rim'], [11, '9'])).toBe('9초')
    expect(read([8, '1'], [14, '9'])).toBe('19초')
  })

  it('distinguishes compact eights from zeroes on either side of one minute', () => {
    expect(read([8, '1'], [14, '8'])).toBe('18초')
    expect(read([8, '1'], [14, '0'])).toBe('10초')
    expect(read([7, '4'], [15, '8'])).toBe('48초')
    expect(read([7, '4'], [15, '0'])).toBe('40초')
    expect(read([3, '3'], [10, ':'], [14, '1'], [20, '8'])).toBe('3:18')
    expect(read([3, '9'], [10, ':'], [14, '1'], [20, '0'])).toBe('9:10')
  })

  it('rejoins the confirmed deadline after a single false rise at nine seconds', () => {
    let clock = emptyBuffClock()
    const sent = new Set<string>()
    const alerts: number[] = []
    for (const [index, seconds] of [12, 11, 10, 19, 8, 7, 6, 5].entries()) {
      const now = index * 1000
      clock = advanceBuffClock(clock, seconds, now)
      if (seconds === 19) expect(clock.valid).toBe(false)
      if (seconds === 8) expect(clock).toMatchObject({ valid: true, expiresAt: 12000, cycle: 1 })
      if (!clock.valid) continue
      const item = { id: 'union', name: 'union', cycle: clock.cycle, expiresAt: clock.expiresAt!, warnBeforeSec: 7 }
      if (clusterBuffAlerts([item], now, sent).length) alerts.push(seconds)
    }
    expect(alerts).toEqual([7])
  })

  it('requires new evidence after a gap, a second conflicting read or a real renewal', () => {
    let clock = emptyBuffClock()
    for (const [i, n] of [12, 11, 10, 19].entries()) clock = advanceBuffClock(clock, n, i * 1000)
    expect(advanceBuffClock(clock, 5, 7000).valid).toBe(false)
    expect(advanceBuffClock(advanceBuffClock(clock, null, 3500), 8, 4000).valid).toBe(false)
    const growing = advanceBuffClock(clock, 18, 4000)
    expect(advanceBuffClock(growing, 7, 5000).valid).toBe(false)
    expect(advanceBuffClock(growing, 17, 5000)).toMatchObject({ valid: true, cycle: 2, expiresAt: 22000 })
  })

  it('lets 3:15 recover after a stray 9:16 but respects a confirmed nine-minute renewal', () => {
    let clock = emptyBuffClock()
    for (const [i, n] of [198, 197, 556].entries()) clock = advanceBuffClock(clock, n, i * 1000)
    const restored = advanceBuffClock(clock, 195, 3000)
    expect(restored).toMatchObject({ minute: { confirmed: true, seconds: 195 }, valid: false, error: null })
    const renewed = advanceBuffClock(clock, 555, 3000)
    expect(advanceBuffClock(renewed, 194, 4000).error).toContain('알림 보류')
    expect(advanceBuffClock(clock, 15, 3000).error).toContain('알림 보류')
  })
})
