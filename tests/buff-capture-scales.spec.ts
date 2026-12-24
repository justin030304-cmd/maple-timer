import { expect, test } from '@playwright/test'

// Each sample starts without a cached position, as after a layout change or
// an interrupted capture. Both crops use exactly the same resampled pixels.
// At 740px only the intermediate 33px Union outline passes. At 800px
// the outline is valid but the nine-second label sits one pixel left.
for (const width of [602, 688, 740, 774, 800, 860, 960]) {
  test(`buff icons and seconds survive both capture areas at ${width}px`, async ({ page }) => {
    test.setTimeout(90_000)
    await page.goto('/')
    const { rows, movedTimes } = await page.evaluate(async width => {
      const { matchBuffs, recognizeBuffTime, verifyBuffEdges, relocateBuff } = await import('/src/lib/' + 'buffs.ts') as typeof import('../src/lib/buffs')
      const { BUFF_DIGIT_MODEL } = await import('/src/lib/' + 'buffDigitModel.ts') as typeof import('../src/lib/buffDigitModel')
      async function load(src: string) {
        const image = new Image()
        image.src = src
        await image.decode()
        return image
      }
      const sprite = await load('/src/assets/buff-targets.png')
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      canvas.width = sprite.width
      canvas.height = sprite.height
      ctx.drawImage(sprite, 0, 0)
      const templates = ctx.getImageData(0, 0, sprite.width, sprite.height)
      const samples = [
        { target: 'potion', strip: 'buff-potion-seconds', x: 602, seconds: [29, 24, 18, 12, 10, 9] },
        { target: 'union-wealth', strip: 'buff-union-alert-scales', x: 635, seconds: [27, 13, 10, 9] },
      ] as const
      const height = Math.round(388 * width / 688)
      const areas = [
        { name: 'wide', left: 0, top: 0, height },
        { name: 'bar', left: Math.round(560 * width / 688), top: Math.round(80 * height / 388), height: Math.round(112 * height / 388) },
      ]
      canvas.width = width
      canvas.height = height
      const results = []
      const movedTimes = []
      const priorSlots = new Map<string, ReturnType<typeof matchBuffs>[number]>()
      for (const { target, strip, x, seconds } of samples) {
        const image = await load(`/tests/fixtures/${strip}.png`)
        for (const [index, expected] of seconds.entries()) {
          ctx.drawImage(image, 0, index * 388, 688, 388, 0, 0, width, height)
          const y = target === 'union-wealth' && index === 0 ? 143 : 111
          for (const area of areas) {
            const frame = ctx.getImageData(area.left, area.top, width - area.left, area.height)
            const [match] = matchBuffs(frame, templates, [target])
            const time = match && recognizeBuffTime(frame, match, BUFF_DIGIT_MODEL)
            // Also follow the previously confirmed 34px icon into the row
            // where only a 33px box fits. No full search in this path.
            if (width === 740 && target === 'union-wealth') {
              if (index === 0) priorSlots.set(area.name, match)
              if (index === 1) {
                const prior = priorSlots.get(area.name)
                const moved = prior && relocateBuff(frame, templates, prior)
                movedTimes.push(moved && recognizeBuffTime(frame, moved, BUFF_DIGIT_MODEL)?.seconds)
              }
            }
            results.push({
              label: `${target} ${expected}s (${area.name})`,
              verified: !!match && verifyBuffEdges(frame, templates, match),
              dx: match && Math.abs(match.x + area.left - x * width / 688),
              dy: match && Math.abs(match.y + area.top - y * height / 388),
              expected, time,
            })
          }
        }
      }
      return { rows: results, movedTimes }
    }, width)
    expect(rows).toHaveLength(20)
    if (width === 740) expect(movedTimes).toEqual([13, 13])
    for (const row of rows) {
      expect(row.verified, row.label).toBe(true)
      expect(row.dx, row.label).toBeLessThan(4)
      expect(row.dy, row.label).toBeLessThan(4)
      expect(row.time, row.label).toMatchObject({ format: 'seconds', seconds: row.expected })
    }
  })
}
