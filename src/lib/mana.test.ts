import { describe, expect, it } from 'vitest'
import { advanceMana, emptyMana, manaRuntime, readManaEdge } from './mana'
import { timerRuntime } from './engine'
import { DEFAULT_SETTINGS } from './settings'

function bar(width: number, height: number, end: number, fill = [25, 156, 244]) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const digit = y >= height * .28 && y <= height * .72 && x > 8 && x % 8 < 3
      const color = digit ? [255, 255, 255] : x < end ? fill : [28, 35, 50]
      data.set([...color, 255], (y * width + x) * 4)
    }
  }
  return { width, height, data }
}

describe('manual MP bar', () => {
  it.each([[100, 8, 100], [160, 14, 96], [320, 20, 40], [480, 34, 407]])('finds the blue edge in %dx%d through white text', (w, h, end) => {
    expect(readManaEdge(bar(w, h, end))).toBe(end)
    expect(readManaEdge(bar(w, h, end, [68, 201, 252]))).toBe(end)
  })
  it('rejects red HP, green EXP, blank, overly broad and malformed input', () => {
    for (const color of [[255, 35, 35], [88, 196, 25], [27, 39, 50]]) {
      expect(readManaEdge(bar(180, 18, 148, color))).toBeNull()
    }
    expect(readManaEdge(bar(200, 160, 120))).toBeNull()
    expect(readManaEdge({ ...bar(100, 12, 84), width: 200 })).toBeNull()
  })
  it('ignores a stray distant icon, a row of blue noise and isolated pixels', () => {
    const sample = bar(200, 20, 114)
    for (let y = 0; y < 20; y++) {
      for (let x = 114; x < 200; x++) {
        if (y === 0 || x > 180 || x === 117) sample.data.set([10, 170, 240, 255], (y * 200 + x) * 4)
      }
    }
    expect(readManaEdge(sample)).toBe(114)
  })
})

const start = advanceMana(advanceMana(emptyMana, 100, 0), 100, 200)
const observe = (state: typeof emptyMana, ...edges: number[]) =>
  edges.reduce((s, edge) => advanceMana(s, edge, s.lastReadAt! + 200), state)

describe('MP consumption timer', () => {
  it('waits for live samples and keeps the deadline while recovering', () => {
    expect(manaRuntime(advanceMana(emptyMana, 100, 0), 0, 5).status).toBe('waiting')
    expect(manaRuntime(start, 0, 5).remainingSec).toBe(5)
    const recovered = observe(start, 175, 175)
    expect(recovered.edge).toBe(175)
    expect(recovered.idleSince).toBe(200)
    const before = advanceMana(recovered, 175, 3100)
    expect(manaRuntime(before, 5200, 5).status).toBe('running')
    const after = advanceMana(before, 182, 5200)
    expect(manaRuntime(after, 5200, 5).status).toBe('expired')
    expect(observe(after, 182, 182).lastSpentAt).toBeNull()
  })
  it('counts a confirmed drop after a refill even when MP is still above the starting level', () => {
    const spent = observe(start, 170, 170, 150, 150)
    expect(spent).toMatchObject({ edge: 150, idleSince: 800, lastSpentAt: 800 })
    expect(observe(spent, 150, 150, 150).lastSpentAt).toBe(800)
  })
  it('suppresses a pending decrease at the deadline and rejects a one-frame dip or spike', () => {
    const before = advanceMana(start, 100, 2800)
    const candidate = advanceMana(before, 90, 5200)
    expect(manaRuntime(candidate, 5200, 5).status).toBe('running')
    expect(manaRuntime(observe(candidate, 100), 5400, 5).status).toBe('expired')
    expect(observe(candidate, 90).idleSince).toBe(5200)
    expect(observe(start, 200, 100, 100, 100).lastSpentAt).toBeNull()
  })
  it('detects small sustained decreases but discards one-pixel jitter', () => {
    expect(observe(start, 99, 99, 100, 101, 100).lastSpentAt).toBeNull()
    expect(observe(start, 99, 99, 99)).toMatchObject({ lastSpentAt: 400, edge: 99 })
  })
  it('holds expiry on loss or stale frames, reacquires without inferring MP spent behind the obstruction', () => {
    const spent = observe(start, 80, 80)
    expect(manaRuntime(spent, 4000, 5).status).toBe('error')
    expect(advanceMana(spent, 50, 4000).idleSince).toBeNull()
    const lost = advanceMana(spent, null, 900)
    expect(manaRuntime(lost, 11000, 5).status).toBe('error')
    const fresh = observe(advanceMana(lost, 52, 11000), 52)
    expect(fresh).toMatchObject({ lastSpentAt: 400, idleSince: 11200 })
    expect(manaRuntime(fresh, 11200, 5).remainingSec).toBe(5)
  })
  it('requires sharing, a selection and an enabled hunting alert', () => {
    const monitor = { ...DEFAULT_SETTINGS.monitors.find(m => m.kind === 'exp')!, roi: { x: .2, y: .7, width: .2, height: .025 } }
    const options = { expIdleSec: 5, mana: { ...start, lastReadAt: 6500 }, hasSource: true }
    expect(timerRuntime(monitor, null, 6500, options).status).toBe('expired')
    expect(timerRuntime(monitor, null, 6500, { ...options, hasSource: false }).status).toBe('waiting')
    expect(timerRuntime({ ...monitor, enabled: false }, null, 6500, options).status).toBe('disabled')
    expect(timerRuntime({ ...monitor, roi: null }, null, 6500, options).status).toBe('unconfigured')
  })
})
