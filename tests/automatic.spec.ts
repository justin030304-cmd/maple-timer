import { expect, test, type Page } from '@playwright/test'
import { DEFAULT_SETTINGS, SETTINGS_KEY } from '../src/lib/settings'

type Layout = 'standard' | 'shifted' | 'resized' | 'empty'
type Game = { layout: (mode: Layout) => void; timerAreas: number[]; searches: { targets: string[]; transferred: boolean; templates: boolean }[] }

async function installGame(page: Page) {
  await page.addInitScript(() => {
    const game = window as unknown as Game
    game.timerAreas = []
    game.searches = []
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (data, transfer?: Transferable[] | StructuredSerializeOptions) {
      if (data?.frame && data.targets) game.searches.push({
        targets: data.targets, transferred: Array.isArray(transfer) && transfer.includes(data.frame.data.buffer), templates: !!data.templates,
      })
      if (data?.frame && 'cached' in data) game.timerAreas.push(data.frame.width * data.frame.height)
      return Reflect.apply(send, this, [data, transfer])
    }
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: async () => {
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')!
      const [timer, shiftedTimer, potion, union] = await Promise.all([
        'countdown/01', 'countdown/02', 'buff-potion-seconds', 'buff-union-alert-scales',
      ].map(async name => {
        const image = new Image()
        image.src = '/tests/fixtures/' + name + '.png'
        await image.decode()
        return image
      }))
      game.layout = mode => {
        const moved = mode === 'shifted'
        canvas.width = mode === 'resized' ? 1600 : 1376
        canvas.height = mode === 'resized' ? 900 : 776
        ctx.fillStyle = '#17171a'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        if (mode === 'empty') return
        // Move all three items outside both normal search regions.
        ctx.drawImage(moved ? shiftedTimer : timer, moved ? 24 : canvas.width / 2 - 150, moved ? 456 : 32)
        const x = moved ? 120 : canvas.width - 200, y = moved ? 604 : 128
        ctx.drawImage(potion, 589, 100 + (moved ? 388 : 0), 60, 56, x, y, 60, 56)
        ctx.drawImage(union, 620, moved ? 488 : 132, 60, 56, x + 80, y, 60, 56)
      }
      game.layout('standard')
      return canvas.captureStream(10)
    } })
  })
}

test('sharing alone discovers both buffs and the booster, follows a move and a resize, then clears', async ({ page }) => {
  test.setTimeout(45_000)
  await installGame(page)
  await page.goto('/')
  const timer = page.locator('.kind-countdown')
  const potion = page.locator('.kind-buff').filter({ hasText: '비약' })
  const union = page.locator('.kind-buff').filter({ hasText: '유니온의 부' })
  const layout = (mode: Layout) => page.evaluate(value => (window as unknown as Game).layout(value), mode)
  const readings = async (countdown: string, a: number, b: number) => {
    await expect(timer).toContainText('최근 읽은 시간: ' + countdown + '초', { timeout: 10_000 })
    await expect(potion.locator('.timer-digits')).toHaveText(a + '초', { timeout: 10_000 })
    await expect(union.locator('.timer-digits')).toHaveText(b + '초', { timeout: 10_000 })
    await expect(page.locator('.kind-buff canvas.region-thumbnail')).toHaveCount(2)
  }
  await page.getByRole('button', { name: '화면 공유 시작' }).click()
  await readings('14.36', 29, 27)
  await expect.poll(() => page.evaluate(() => (window as unknown as Game).timerAreas.at(-1))).toBeLessThan(25_000)
  await layout('shifted')
  await readings('13.38', 24, 13)
  await layout('resized')
  await readings('14.36', 29, 27)
  await layout('empty')
  await expect(page.locator('.kind-buff canvas, .kind-countdown canvas')).toHaveCount(0, { timeout: 8000 })
  await expect(page.locator('.kind-buff .timer-digits, .kind-countdown .timer-digits')).toHaveText(['--:--', '--:--', '--:--'])
  await expect(page.locator('.activity-row').filter({ hasText: /종료됩니다|종료를 확인/ })).toHaveCount(0)
  await page.getByRole('button', { name: '공유 종료' }).click()
})

test('old crops cannot pin a search, disabled targets stay off and a failed timer worker restarts', async ({ page }) => {
  await installGame(page)
  await page.addInitScript(({ key, settings }) => {
    localStorage.setItem(key, JSON.stringify({ version: 1, settings }))
  }, { key: SETTINGS_KEY, settings: { ...DEFAULT_SETTINGS, monitors: DEFAULT_SETTINGS.monitors.map(m => ({
    ...m, enabled: m.buffTarget === 'potion' || m.kind === 'countdown',
    roi: { x: .1, y: .8, width: .1, height: .1 }, warnBeforeSec: 4,
  })) } })
  await page.route('**/countdownWorker.ts*', route => route.abort(), { times: 1 })
  await page.goto('/')
  await page.getByRole('button', { name: '화면 공유 시작' }).click()
  const timer = page.locator('.kind-countdown')
  await expect(timer).toContainText('자동으로 다시 시작')
  await expect(timer).toContainText('최근 읽은 시간: 14.36초')
  await expect(timer.locator('.row-rule')).toContainText('4초 전')
  await expect(page.locator('.kind-buff .timer-digits')).toHaveText(['29초', 'OFF'])
  await expect(page.locator('.kind-buff .roi-link, .kind-countdown .roi-link')).toHaveCount(0)
  await page.getByRole('button', { name: '공유 종료' }).click()
})

test('buffs share a search while setting changes preserve independently tracked icons', async ({ page }) => {
  await installGame(page)
  await page.goto('/')
  await page.getByRole('button', { name: '화면 공유 시작' }).click()
  const potion = page.locator('.kind-buff').first()
  const union = page.locator('.kind-buff').last()
  const searches = () => page.evaluate(() => (window as unknown as Game).searches)
  await expect(page.locator('.kind-buff canvas')).toHaveCount(2, { timeout: 10000 })
  const initial = await searches()
  expect(initial).toHaveLength(1)
  expect(initial[0]).toEqual({ targets: ['potion', 'union-wealth'], transferred: true, templates: true })
  await potion.locator('.monitor-name').click()
  await potion.getByRole('spinbutton').fill('8')
  await page.waitForTimeout(1000)
  expect(await searches()).toEqual(initial)
  await potion.getByRole('switch').click()
  await expect(potion.locator('.timer-digits')).toHaveText('OFF')
  await expect(union.locator('canvas')).toBeVisible()
  await potion.getByRole('switch').click()
  await expect(page.locator('.kind-buff canvas')).toHaveCount(2)
  expect((await searches()).slice(initial.length)).toEqual([{ targets: ['potion'], transferred: true, templates: false }])
  await page.getByRole('button', { name: '공유 종료' }).click()
})
