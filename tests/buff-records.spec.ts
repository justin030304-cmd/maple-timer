import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { DEFAULT_SETTINGS, SETTINGS_KEY } from '../src/lib/settings'

type Capture = { drawBuff: (row: number) => void; showMinutes: (obscured: boolean) => void }

async function setup(page: Page) {
  await page.addInitScript(({ key, settings }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ version: 1, settings }))
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: async () => {
      const image = new Image()
      image.src = '/tests/fixtures/buff-potion-seconds.png'
      const minutes = new Image()
      minutes.src = '/tests/fixtures/buff-overlaid-minutes.png'
      await Promise.all([image.decode(), minutes.decode()])
      const canvas = document.createElement('canvas')
      canvas.width = 1920
      canvas.height = 1080
      const context = canvas.getContext('2d')!
      const capture = window as unknown as Capture
      capture.drawBuff = row => {
        context.fillStyle = '#151e19'
        context.fillRect(0, 0, canvas.width, canvas.height)
        if (row >= 0) context.drawImage(image, 589, 100 + row * 388, 60, 56, 1650, 128, 60, 56)
      }
      capture.showMinutes = obscured => {
        capture.drawBuff(-1)
        context.drawImage(minutes, 0, 200, 552, 100, 1344, 4, 552, 100)
        if (obscured) {
          // Cover the minute and colon of the recorded 9:12 label, leaving the icon edges and 12 intact.
          context.fillStyle = 'rgba(24,24,24,.92)'
          context.fillRect(1344 + 325, 4 + 21 + 20, 28, 23)
        }
      }
      capture.drawBuff(0)
      return canvas.captureStream(10)
    } })
  }, { key: SETTINGS_KEY, settings: {
    ...DEFAULT_SETTINGS, soundEnabled: false,
    monitors: DEFAULT_SETTINGS.monitors.map(m => ({ ...m, enabled: m.buffTarget === 'potion' })),
  } })
  await page.goto('/')
}

test('FHD: opt in while tracking, inspect a time drop and recovery, download only icons, persist and delete', async ({ page }) => {
  test.setTimeout(55_000)
  await setup(page)
  const toggle = page.getByRole('switch', { name: '인식 오류 자동 기록' })
  const reading = page.locator('.kind-buff').first()
  const digits = reading.locator('.timer-digits')
  const draw = (row: number) => page.evaluate(i => (window as unknown as Capture).drawBuff(i), row)
  await expect(toggle).not.toBeChecked()
  await page.getByRole('button', { name: '화면 공유 시작' }).click()
  await expect(digits).toHaveText('29초', { timeout: 12_000 })
  await draw(3)
  await expect(digits).toHaveText('12초')
  await expect(page.getByRole('button', { name: '기록 0건' })).toBeDisabled()
  await toggle.click()
  await draw(1)
  await expect(digits).toHaveText('24초')
  await draw(3)
  await expect(digits).toHaveText('12초')
  await page.getByRole('button', { name: '기록 1건' }).click()
  const records = page.locator('.buff-record-list')
  await expect(records).toContainText('시간 급감')
  await expect(records).toContainText('24초 → 12초')
  await expect(records).toContainText('1920×1080')
  await draw(-1)
  await expect(reading).toContainText(/재확인 중|찾는 중|자동 탐색 중/)
  await draw(3)
  await expect(records).toContainText('아이콘 재감지', { timeout: 9000 })
  await expect(page.getByRole('button', { name: '기록 2건' })).toBeVisible()
  await page.getByRole('button', { name: '공유 종료' }).click()
  await page.reload()
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await expect(page.getByRole('button', { name: '기록 2건' })).toBeEnabled()
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button', { name: '인식 오류 기록 다운로드' }).click()
  const file = await downloaded
  expect(file.suggestedFilename()).toMatch(/^maple-buffs-.*\.json$/)
  const json = JSON.parse(await readFile(await file.path(), 'utf8'))
  expect(json.records).toHaveLength(2)
  const drop = json.records[1]
  expect(drop).toMatchObject({ reason: 'time-drop', buffs: [{ target: 'potion', previous: { time: { seconds: 24 } },
    current: { time: { seconds: 12 }, source: { width: 1920, height: 1080 } } }] })
  for (const record of json.records) {
    const { previous, current } = record.buffs[0]
    for (const sample of [previous, current]) {
      expect(sample.iconPng).toMatch(/^data:image\/png;base64,/)
      const png = Buffer.from(sample.iconPng.split(',')[1], 'base64')
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([sample.iconSize, sample.iconSize])
      expect(sample.iconSize).toBeLessThanOrEqual(36)
      expect(sample.pixels).toBeUndefined()
    }
  }
  expect(JSON.stringify(json)).not.toMatch(/voiceURI|speechText|data:video|data:audio/)
  await page.getByRole('button', { name: '인식 오류 기록 삭제' }).click()
  await page.getByRole('button', { name: '취소', exact: true }).click()
  await expect(page.getByRole('button', { name: '기록 2건' })).toBeEnabled()
  await page.getByRole('button', { name: '인식 오류 기록 삭제' }).click()
  await page.getByRole('button', { name: '모두 삭제' }).click()
  await expect(page.getByRole('button', { name: '기록 0건' })).toBeDisabled()
  await page.reload()
  await expect(toggle).not.toBeChecked()
  await expect(page.getByRole('button', { name: '인식 오류 기록 다운로드' })).toBeDisabled()
})

test('a partly obscured FHD minute label saves its before and after icons without declaring an alert', async ({ page }) => {
  await setup(page)
  await page.getByRole('switch', { name: '인식 오류 자동 기록' }).click()
  await page.getByRole('button', { name: '화면 공유 시작' }).click()
  const digits = page.locator('.kind-buff .timer-digits').first()
  await expect(digits).toHaveText('29초', { timeout: 12_000 })
  await page.evaluate(() => (window as unknown as Capture).showMinutes(false))
  await expect(digits).toHaveText('9:12', { timeout: 10_000 })
  await page.evaluate(() => (window as unknown as Capture).showMinutes(true))
  const list = page.locator('.buff-record-list')
  await page.getByRole('button', { name: /기록 [1-9]\d*건/ }).click()
  const drop = list.locator('li').filter({ hasText: '시간 급감' })
  // Keep the rejected value for diagnostics, but hide it from the live clock.
  await expect(drop).toContainText('9:12 → 12초')
  await expect(digits).toHaveText('--:--')
  await expect(page.locator('.kind-buff').first()).toContainText('알림 보류')
  await expect(drop.locator('canvas')).toHaveCount(2)
  await expect(list).not.toContainText('종료 알림')
})

test('concurrent diagnostic writes retain only the newest 30 entries in the browser', async ({ page }) => {
  await page.goto('/')
  const newest = await page.evaluate(async () => {
    const { buffRecords } = await import('/src/lib/' + 'buffRecordStore.ts') as typeof import('../src/lib/buffRecordStore')
    await Promise.all(Array.from({ length: 32 }, (_, at) => buffRecords({ at, reason: 'alert', buffs: [] })))
    return (await buffRecords('read')).map(record => record.at)
  })
  expect(newest).toEqual(Array.from({ length: 30 }, (_, i) => 31 - i))
  await page.reload()
  await expect(page.getByRole('button', { name: '기록 30건' })).toBeEnabled()
})

test('storage restrictions do not interrupt the live tracker', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { get() { throw new Error('Blocked') } }))
  await setup(page)
  await page.getByRole('switch', { name: '인식 오류 자동 기록' }).click()
  await expect(page.getByRole('alert')).toContainText('저장 공간')
  await page.getByRole('button', { name: '화면 공유 시작' }).click()
  const digits = page.locator('.kind-buff .timer-digits').first()
  await expect(digits).toHaveText('29초', { timeout: 12_000 })
  await page.evaluate(() => (window as unknown as Capture).drawBuff(3))
  await expect(digits).toHaveText('12초')
  await page.evaluate(() => (window as unknown as Capture).drawBuff(5))
  await expect(digits).toHaveText('9초')
  await expect(page.getByRole('button', { name: '기록 0건' })).toBeDisabled()
})
