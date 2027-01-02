import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { DEFAULT_SETTINGS, SETTINGS_KEY } from '../src/lib/settings'

type SpokenAlert = { text: string; voiceURI: string | null; volume: number; rate: number }

declare global {
  interface Window {
    __capture?: { canvas: HTMLCanvasElement; stream: MediaStream; track: MediaStreamTrack & { requestFrame?: () => void } }
    __tones?: number[]
    __gainStages?: Array<{ param: AudioParam; peak: number }>
    __captureOptions?: DisplayMediaStreamOptions
    __spoken?: SpokenAlert[]
    __cancelCount?: number
    __loadSpeechVoices?: () => void
    __experienceAnimation?: number
    __previewPngs?: number
    __manaAnimation?: number
    __ocrRecognizePosts?: number
  }
}

const card = (page: Page, name: string) => page.locator('.monitor-item').filter({ has: page.getByRole('button', { name, exact: true }) })
const stored = (page: Page) => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).settings, SETTINGS_KEY)

async function mockCapture(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { configurable: true, value: async (options: DisplayMediaStreamOptions) => {
      const canvas = document.createElement('canvas')
      canvas.width = 1280; canvas.height = 720
      const context = canvas.getContext('2d')!
      context.fillStyle = '#111111'; context.fillRect(0, 0, canvas.width, canvas.height)
      const stream = canvas.captureStream(10)
      const track = stream.getVideoTracks()[0]
      window.__capture = { canvas, stream, track }
      window.__captureOptions = options
      return stream
    } })
  })
}

/** A deterministic browser speech engine: tests verify utterances, never claim speaker output. */
async function mockSpeech(page: Page, delayedVoices = false, stalledPlayback = false) {
  await page.addInitScript(({ delayed, stalled }) => {
    const voices = [
      { name: 'Microsoft SunHi - Korean (Korea)', lang: 'ko-KR', voiceURI: 'uri-sunhi', localService: true, default: true },
      { name: 'Microsoft InJoon - Korean (Korea)', lang: 'ko-KR', voiceURI: 'uri-injoon', localService: true, default: false },
      { name: 'English voice', lang: 'en-US', voiceURI: 'uri-english', localService: true, default: false },
    ]
    let available = delayed ? [] : voices
    window.__spoken = []
    window.__cancelCount = 0
    class MockUtterance extends EventTarget {
      text: string
      lang = ''
      voice: typeof voices[number] | null = null
      volume = 1
      rate = 1
      pitch = 1
      onend: ((event: Event) => void) | null = null
      onerror: ((event: Event) => void) | null = null
      onstart: ((event: Event) => void) | null = null
      constructor(text = '') { super(); this.text = text }
    }
    const synthesis = Object.assign(new EventTarget(), {
      speaking: false,
      pending: false,
      paused: false,
      onvoiceschanged: null as ((event: Event) => void) | null,
      getVoices: () => available,
      speak: (utterance: MockUtterance) => {
        window.__spoken!.push({ text: utterance.text, voiceURI: utterance.voice?.voiceURI ?? null, volume: utterance.volume, rate: utterance.rate })
        synthesis.speaking = true
        if (stalled) return
        const start = new Event('start')
        utterance.dispatchEvent(start); utterance.onstart?.(start)
        setTimeout(() => {
          synthesis.speaking = false
          const end = new Event('end')
          utterance.dispatchEvent(end); utterance.onend?.(end)
        }, 20)
      },
      cancel: () => { window.__cancelCount! += 1; synthesis.speaking = false; synthesis.pending = false },
      pause: () => { synthesis.paused = true },
      resume: () => { synthesis.paused = false },
    })
    window.__loadSpeechVoices = () => {
      available = voices
      const event = new Event('voiceschanged')
      synthesis.dispatchEvent(event); synthesis.onvoiceschanged?.(event)
    }
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: synthesis })
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, value: MockUtterance })
  }, { delayed: delayedVoices, stalled: stalledPlayback })
}

async function seedRegions(page: Page, expIdleSec = 5) {
  await page.addInitScript(({ key, settings }) => {
    localStorage.setItem(key, JSON.stringify({ version: 1, settings }))
  }, { key: SETTINGS_KEY, settings: { ...DEFAULT_SETTINGS, expDetectionMode: 'ocr', expIdleSec, monitors: DEFAULT_SETTINGS.monitors.map(monitor => ({ ...monitor, audio: {sound: 'inherit', volume: 1, voiceURI: '', speechText: ''}, enabled: monitor.kind === 'exp' ? false : monitor.enabled, roi: { x: .1, y: .1, width: .4, height: .2 } })) } })
}

async function seedExperience(page: Page, expIdleSec = 5) {
  await page.addInitScript(({ key, settings }) => {
    localStorage.setItem(key, JSON.stringify({ version: 1, settings }))
  }, { key: SETTINGS_KEY, settings: {
    ...DEFAULT_SETTINGS, expDetectionMode: 'ocr', expIdleSec,
    monitors: DEFAULT_SETTINGS.monitors.map(monitor => ({ ...monitor, audio: {sound: 'inherit', volume: 1, voiceURI: '', speechText: ''}, enabled: monitor.kind === 'exp', roi: monitor.kind === 'exp' ? { x: .1, y: .1, width: .4, height: .2 } : null })),
  } })
}

// Static digits in a live capture still arrive on new frames. Change one
// pixel outside the measured region so the browser continues delivering them.
async function keepExperienceLive(page: Page) {
  await page.evaluate(() => {
    const { canvas, track } = window.__capture!
    const context = canvas.getContext('2d')!
    let phase = false
    window.__experienceAnimation = window.setInterval(() => {
      context.save()
      context.fillStyle = phase ? '#111' : '#333'
      context.fillRect(0, 0, 1, 1)
      context.restore()
      track.requestFrame?.()
      phase = !phase
    }, 160)
  })
}

/** A generated green EXP bar is an integration fixture, not a game screenshot. */
async function drawExperience(page: Page, text: string, animateBar = false, dimBorders = false) {
  await page.evaluate(({ text, animate, dimBorders }) => {
    if (window.__experienceAnimation !== undefined) clearInterval(window.__experienceAnimation)
    const capture = window.__capture!
    const context = capture.canvas.getContext('2d')!
    let phase = 0
    const draw = () => {
      context.fillStyle = '#111111'
      context.fillRect(0, 0, 1280, 720)
      context.fillStyle = '#4f9d32'
      context.fillRect(128, 72, 512, 144)
      context.fillStyle = phase % 2 ? '#77ad43' : '#638f3b'
      context.fillRect(128, 72, 512 * ((phase % 5) + 1) / 5, 144)
      if (dimBorders) {
        context.fillStyle = '#646464'
        context.fillRect(128, 120, 512, 2)
        context.fillRect(128, 166, 512, 2)
      }
      context.fillStyle = '#fffefb'
      context.font = '22px monospace'
      context.textAlign = 'left'
      context.textBaseline = 'middle'
      context.fillText(text, 142, 144)
      capture.track.requestFrame?.()
      phase++
    }
    draw()
    if (animate) window.__experienceAnimation = window.setInterval(draw, 220)
  }, { text, animate: animateBar, dimBorders })
  if (!animateBar) await keepExperienceLive(page)
}

const experienceMessage = '경험치 숫자가 5초 동안 변하지 않았습니다.'
const experienceLog = (page: Page) => page.locator('.activity-row').filter({ hasText: experienceMessage })

async function beginCapture(page: Page) {
  await page.getByRole('button', { name: '화면 공유 시작', exact: true }).click()
  await expect(page.getByText('화면 공유 중', { exact: true })).toBeVisible()
  await expect.poll(() => page.locator('video.screen-video').evaluate(video => (video as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(2)
}

async function changeFrame(page: Page, color = '#ffffff') {
  await page.evaluate(color => {
    const capture = window.__capture!
    const context = capture.canvas.getContext('2d')!
    context.fillStyle = color; context.fillRect(0, 0, 1280, 720)
    capture.track.requestFrame?.()
  }, color)
}


/** Deliberately synthetic fixtures exercise the pipeline, not game-screenshot accuracy. */
async function drawRuneFixture(page: Page, kind: 'diamond' | 'violet' | 'violet-near-map' | 'outside' | 'square' | 'circle' | 'annotation') {
  await page.evaluate(kind => {
    const capture = window.__capture!
    const context = capture.canvas.getContext('2d')!
    context.fillStyle = '#111111'
    context.fillRect(0, 0, capture.canvas.width, capture.canvas.height)
    if (kind === 'annotation') {
      context.strokeStyle = '#ff2020'; context.lineWidth = 3
      context.strokeRect(190, 100, 90, 70)
    } else {
      const centerX = kind === 'outside' ? 900 : 260
      const centerY = kind === 'outside' ? 400 : 140
      for (let y = -8; y <= 8; y++) for (let x = -8; x <= 8; x++) {
        const distance = kind === 'square' ? Math.max(Math.abs(x), Math.abs(y)) : kind === 'circle' ? Math.sqrt(x * x + y * y) : Math.abs(x) + Math.abs(y)
        if (distance > 8) continue
        context.fillStyle = (kind === 'violet' || kind === 'violet-near-map') ? distance >= 7 ? '#f5f5fb' : kind === 'violet-near-map' ? '#ae6cc4' : '#ae53e3' : distance >= 7 ? '#d64adb' : distance >= 6 ? '#f5f5fb' : '#2adde7'
        context.fillRect(centerX + x, centerY + y, 1, 1)
      }
    }
    if (kind === 'violet-near-map') {
      context.fillStyle = '#a04bb9'; context.fillRect(270, 80, 1, 125)
    }
    capture.track.requestFrame?.()
  }, kind)
}

const runeMessage = '룬 아이콘 후보가 감지되었습니다. 미니맵을 확인해 주세요.'
const runeLog = (page: Page) => page.locator('.activity-row').filter({ hasText: runeMessage })

test('opens the real sharing workspace without demo controls or invented timers', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: '사냥에만 집중하세요.' })).toBeVisible()
  await expect(page.getByRole('button', { name: '화면 공유 시작', exact: true })).toBeVisible()
  await expect(page.getByText(/데모|가상/)).toHaveCount(0)
  await expect(card(page, '룬').locator('.timer-digits')).toHaveText('대기')
  await expect(card(page, '경험치 변화').locator('.timer-digits')).toHaveText('--:--')
  await page.waitForTimeout(1100)
  await expect(card(page, '룬').locator('.timer-digits')).toHaveText('대기')
  await expect(page.getByRole('button', { name: '데모 일시정지', exact: true })).toHaveCount(0)
})

test('draws source-relative ROI on a real stream, moves it by keyboard, and persists across reload', async ({ page }) => {
  await mockCapture(page)
  await page.goto('/')
  await beginCapture(page)
  await page.locator('.roi-chips').getByRole('button', { name: '룬', exact: true }).click()
  const stage = page.getByRole('group', { name: /룬 인식 영역 편집/ })
  const box = (await stage.boundingBox())!
  await page.mouse.move(box.x + box.width * .2, box.y + box.height * .25)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * .6, box.y + box.height * .65, { steps: 8 })
  await page.mouse.up()
  const roi = (await stored(page)).monitors.find((m: { id: string }) => m.id === 'rune').roi
  expect(roi.x).toBeCloseTo(.2, 2)
  expect(roi.y).toBeCloseTo(.25, 2)
  expect(roi.width).toBeCloseTo(.4, 2)
  expect(roi.height).toBeCloseTo(.4, 2)
  await stage.press('ArrowRight')
  expect((await stored(page)).monitors[0].roi.x).toBeCloseTo(.21, 2)
  await page.reload()
  await expect(card(page, '룬').getByRole('button', { name: '인식 영역 수정' })).toBeVisible()
  expect((await stored(page)).monitors[0].roi.width).toBeCloseTo(.4, 2)
  await beginCapture(page)
  await expect(page.locator('.roi-region')).toHaveCount(1)
})

test('independent module toggles survive reload', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('switch', { name: '룬 활성화', exact: true }).click()
  await expect(card(page, '룬').locator('.timer-digits')).toHaveText('OFF')
  await expect(page.getByRole('switch', { name: '경험치 변화 활성화', exact: true })).toBeChecked()
  await page.reload()
  await expect(page.getByRole('switch', { name: '룬 활성화', exact: true })).not.toBeChecked()
  await expect(page.getByRole('switch', { name: '경험치 변화 활성화', exact: true })).toBeChecked()
})

test('automatically enables both supported buffs and preserves per-target settings', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('button', {name:'새 버프 추가',exact:true})).toHaveCount(0)
  await expect(card(page,'경험치 쿠폰')).toHaveCount(0)
  await expect(card(page,'재물 획득의 비약')).toHaveCount(0)
  await expect(page.getByRole('heading',{name:'부스터 알림',exact:true})).toHaveCount(1)
  await expect(page.getByRole('button',{name:'비약·유니온의 부 등록'})).toHaveCount(0)
  await expect(page.locator('.roi-chips button')).toHaveText(['룬','경험치 변화'])
  for(const name of ['비약','유니온의 부','부스터']){
    await expect(card(page,name).getByRole('switch')).toBeChecked()
    await expect(card(page,name).getByText('자동 인식',{exact:true})).toBeVisible()
    await expect(card(page,name).locator('.roi-link')).toHaveCount(0)
  }
  const buff=card(page,'비약')
  await expect(page.locator('.kind-buff')).toHaveCount(2)
  await buff.getByRole('button',{name:'비약',exact:true}).click()
  await buff.getByRole('spinbutton',{name:'미리 알림 (초)',exact:true}).fill('15')
  await expect(buff.getByRole('spinbutton',{name:'지속 시간 (초)',exact:true})).toHaveCount(0)
  await page.reload()
  await buff.getByRole('button',{name:'비약',exact:true}).click()
  await expect(buff.getByRole('spinbutton',{name:'미리 알림 (초)',exact:true})).toHaveValue('15')
  expect((await stored(page)).monitors.find((m:{buffTarget?:string})=>m.buffTarget==='potion').roi).toBeNull()
  await expect(buff.getByRole('button',{name:'영역 초기화'})).toHaveCount(0)
  await buff.getByRole('switch').click()
  await page.reload()
  await expect(buff.getByRole('switch')).not.toBeChecked()
  await expect(card(page,'유니온의 부').getByRole('switch')).toBeChecked()
  await expect(card(page,'유니온의 부')).toHaveCount(1)
})

test('prefers a Korean female voice and preserves voice, speed, volume, and mute choices', async ({ page }) => {
  await mockSpeech(page)
  await page.goto('/')
  await page.getByRole('button', { name: '알림 설정 열기', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '나에게 맞는 알림' })
  await expect(dialog.getByRole('combobox', { name: '알림 방식', exact: true })).toHaveValue('speech')
  await dialog.getByRole('slider', { name: '알림 음량', exact: true }).fill('0.24')
  await dialog.getByRole('slider', { name: '말하기 속도', exact: true }).fill('0.9')
  await dialog.getByRole('button', { name: '알림 소리 테스트', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.__spoken!.length)).toBe(1)
  expect(await page.evaluate(() => window.__spoken![0])).toMatchObject({ voiceURI: 'uri-sunhi', volume: .24, rate: .9 })
  await dialog.getByRole('combobox', { name: '알림 음성', exact: true }).selectOption('uri-injoon')
  await dialog.getByRole('button', { name: '알림 소리 테스트', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.__spoken!.length)).toBe(2)
  expect(await page.evaluate(() => window.__spoken![1].voiceURI)).toBe('uri-injoon')
  await dialog.getByRole('switch', { name: '소리 알림 활성화', exact: true }).click()
  await page.reload()
  await page.getByRole('button', { name: '알림 설정 열기', exact: true }).click()
  await expect(dialog.getByRole('switch', { name: '소리 알림 활성화', exact: true })).not.toBeChecked()
  await expect(dialog.getByRole('slider', { name: '알림 음량', exact: true })).toHaveValue('0.24')
  await expect(dialog.getByRole('slider', { name: '말하기 속도', exact: true })).toHaveValue('0.9')
  await expect(dialog.getByRole('combobox', { name: '알림 음성', exact: true })).toHaveValue('uri-injoon')
  expect(await stored(page)).toMatchObject({ volume: .24, speechRate: .9, voiceURI: 'uri-injoon', soundEnabled: false })
})

test('refreshes the voice list after delayed browser voice discovery', async ({ page }) => {
  await mockSpeech(page, true)
  await page.goto('/')
  await page.getByRole('button', { name: '알림 설정 열기', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('option', { name: /Microsoft SunHi/ })).toHaveCount(0)
  await page.evaluate(() => window.__loadSpeechVoices!())
  await expect(dialog.getByRole('option', { name: /Microsoft SunHi/ })).toHaveCount(1)
  await dialog.getByRole('button', { name: '알림 소리 테스트', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.__spoken!.length)).toBe(1)
  expect(await page.evaluate(() => window.__spoken![0].voiceURI)).toBe('uri-sunhi')
})

test('missing Korean voices show an error without playing a bell or changing the saved choice', async ({ page }) => {
  await trackBellNotes(page)
  await mockSpeech(page, true)
  await page.goto('/')
  await page.getByRole('button', { name: '알림 설정 열기', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '나에게 맞는 알림' })
  await dialog.getByRole('button', { name: '알림 소리 테스트', exact: true }).click()
  await expect(dialog.getByRole('status')).toContainText('사용 가능한 한국어 음성이 없습니다.')
  await expect(dialog.getByRole('button', { name: '알림 소리 테스트', exact: true })).toBeEnabled()
  await expect(page.locator('.audio-dock')).toContainText('음성 확인 필요')
  expect(await page.evaluate(() => window.__tones)).toEqual([])
  expect(await page.evaluate(() => window.__spoken!.length)).toBe(0)
  expect((await stored(page)).notificationSound).toBe('speech')
})

test('editing hunt mode leaves a pending rune voice alone, disabling the rune stops it', async ({ page }) => {
  await mockSpeech(page, false, true)
  await page.goto('/')
  const rune = card(page, '룬')
  await rune.locator('.monitor-name').click()
  await rune.getByRole('button', { name: '소리 미리 듣기' }).click()
  await expect.poll(() => page.evaluate(() => window.__spoken!.length)).toBe(1)
  const before = await page.evaluate(() => window.__cancelCount!)
  await page.getByRole('button', { name: 'MP 소모', exact: true }).click()
  expect(await page.evaluate(() => window.__cancelCount!)).toBe(before)
  await expect(rune.getByRole('button', { name: '재생 대기 중…', exact: true })).toBeDisabled()
  await rune.getByRole('switch').click()
  expect(await page.evaluate(() => window.__cancelCount!)).toBe(before + 1)
})

test('stalled speech reports a visual error without a bell and muting cancels a later pending timeout', async ({ page }) => {
  await trackBellNotes(page)
  await mockSpeech(page, false, true)
  await page.goto('/')
  await page.getByRole('button', { name: '알림 설정 열기', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '나에게 맞는 알림' })
  await dialog.getByRole('button', { name: '알림 소리 테스트', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '음성 재생 대기 중…', exact: true })).toBeDisabled()
  await expect.poll(() => page.evaluate(() => window.__spoken!.length)).toBe(1)
  const cancelBeforeWatchdog = await page.evaluate(() => window.__cancelCount!)
  await expect(dialog.getByRole('status')).toContainText('음성 알림이 시작되지 않았습니다.', { timeout: 12_000 })
  await expect(dialog.getByRole('button', { name: '알림 소리 테스트', exact: true })).toBeEnabled()
  await expect(page.locator('.audio-dock')).toContainText('음성 확인 필요')
  expect(await page.evaluate(() => window.__tones)).toEqual([])
  expect(await page.evaluate(() => window.__cancelCount!)).toBeGreaterThan(cancelBeforeWatchdog)

  // Voice discovery clears the old error; a later cancelled request must not revive it.
  await page.evaluate(() => window.__loadSpeechVoices!())
  await expect(dialog.getByRole('status')).toHaveCount(0)
  await dialog.getByRole('button', { name: '알림 소리 테스트', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '음성 재생 대기 중…', exact: true })).toBeDisabled()
  await expect.poll(() => page.evaluate(() => window.__spoken!.length)).toBe(2)
  await dialog.getByRole('switch', { name: '소리 알림 활성화', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '알림 소리 테스트', exact: true })).toBeEnabled()
  const cancelAfterMute = await page.evaluate(() => window.__cancelCount!)
  await page.waitForTimeout(8500)
  await expect(dialog.getByRole('status')).toHaveCount(0)
  await expect(page.locator('.audio-dock').getByRole('button', { name: '소리 켜기', exact: true })).toContainText('음소거')
  expect(await page.evaluate(() => window.__cancelCount!)).toBe(cancelAfterMute)
  expect((await stored(page)).soundEnabled).toBe(false)
})

test('shows a real local canvas stream without pretending to recognize icons, and handles browser stop', async ({ page }) => {
  const requests: { method: string; url: string; body: string | null }[] = []
  page.on('request', request => requests.push({ method: request.method(), url: request.url(), body: request.postData() }))
  await mockCapture(page)
  await seedRegions(page)
  await page.goto('/')
  await beginCapture(page)
  expect(await page.evaluate(() => window.__captureOptions)).toEqual({ audio: false, video: { frameRate: { ideal: 10, max: 15 } } })
  await expect(card(page, '룬').getByText('아이콘 감시 중', { exact: true })).toBeVisible()
  await expect(card(page, '경험치 쿠폰')).toHaveCount(0)
  await expect(card(page, '경험치 변화').locator('.timer-digits')).toHaveText('OFF')
  await expect(card(page, '룬').locator('.timer-digits')).toHaveText('감시 중')
  await expect.poll(() => page.locator('video').evaluate(video => (video as HTMLVideoElement).videoWidth)).toBe(1280)
  await page.evaluate(() => {
    const capture = window.__capture!
    capture.track.stop()
    capture.track.dispatchEvent(new Event('ended'))
  })
  await expect(page.getByText('공유 종료됨', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '화면 공유 시작', exact: true })).toBeVisible()
  await expect(page.locator('video')).toHaveJSProperty('srcObject', null)
  expect(requests.filter(request => request.method !== 'GET' || request.body !== null || new URL(request.url).hostname !== '127.0.0.1')).toEqual([])
})

test('actual WASM OCR reads exact large EXP values, ignores bar animation, and pauses on unreadable text', async ({ page }) => {
  test.setTimeout(70_000)
  const requests: { method: string; url: string; body: string | null }[] = []
  page.on('request', request => requests.push({ method: request.method(), url: request.url(), body: request.postData() }))
  await mockCapture(page)
  await mockSpeech(page)
  await seedExperience(page)
  await page.goto('/')
  await page.getByRole('button', { name: '소리 알림 활성화', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.__spoken!.length)).toBe(1)
  await beginCapture(page)
  const exp = card(page, '경험치 변화')
  await drawExperience(page, '9,007,199,254,740,992 [67.391%]', true)
  await expect(exp.getByTestId('experience-value')).toHaveText('9,007,199,254,740,992', { timeout: 25_000 })
  await expect(exp.locator('.timer-digits')).toHaveText(/^00:0[1-5]$/)
  // The background keeps changing while the number remains identical.
  await expect(exp.getByText('알림 발생', { exact: true })).toBeVisible({ timeout: 9000 })
  await expect(experienceLog(page)).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => window.__spoken!.length)).toBe(2)
  expect(await page.evaluate(() => window.__spoken![1])).toMatchObject({ text: experienceMessage, voiceURI: 'uri-sunhi' })
  await page.waitForTimeout(1200)
  await expect(experienceLog(page)).toHaveCount(1)

  // These integers differ by one beyond Number.MAX_SAFE_INTEGER.
  await drawExperience(page, '9,007,199,254,740,993 [67.391%]', true)
  await expect(exp.getByTestId('experience-value')).toHaveText('9,007,199,254,740,993', { timeout: 12_000 })
  await expect(exp.locator('.timer-digits')).toHaveText(/^00:0[1-5]$/)
  await drawExperience(page, '')
  await expect(exp.locator('.tiny-status')).toContainText('인식 실패', { timeout: 9000 })
  await expect(exp.locator('.timer-digits')).toHaveText('--:--')
  await expect(exp.getByRole('status')).toContainText('경험치 숫자')
  await exp.locator('.monitor-name').click()
  await expect(exp.getByRole('img', { name: '경험치 원본 인식 영역', exact: true })).toBeVisible()
  await exp.locator('.monitor-name').click()
  await page.getByRole('button', { name: '기록 지우기', exact: true }).click()
  await page.waitForTimeout(6000)
  await expect(experienceLog(page)).toHaveCount(0)
  expect(await page.evaluate(() => window.__spoken!.length)).toBe(2)

  await drawExperience(page, '9,007,199,254,740,993 [67.391%]')
  await expect(exp.locator('.tiny-status')).toContainText('숫자 감시 중', { timeout: 12_000 })
  await expect(exp.locator('.timer-digits')).toHaveText(/^00:0[1-5]$/)
  await page.getByRole('button', { name: '공유 종료', exact: true }).click()
  await expect(page.getByText('공유 종료됨', { exact: true })).toBeVisible()
  await page.waitForTimeout(6000)
  await expect(exp.locator('.timer-digits')).toHaveText('--:--')
  await expect(experienceLog(page)).toHaveCount(0)
  expect(await page.evaluate(() => window.__spoken!.length)).toBe(2)
  expect(requests.some(request => request.url.includes('/ocr/worker.min.js'))).toBe(true)
  expect(requests.some(request => request.url.includes('/ocr/eng.traineddata.gz'))).toBe(true)
  expect(requests.filter(request => request.method !== 'GET' || request.body !== null || (/^https?:/.test(request.url) && new URL(request.url).hostname !== '127.0.0.1'))).toEqual([])
})

for (const mode of ['visual', 'ocr'] as const) {
  test(`${mode} EXP holds its alarm when capture stops and starts a new interval on resume`, async ({ page }) => {
    test.setTimeout(35_000)
    await mockCapture(page)
    await mockSpeech(page)
    const roi = mode === 'ocr' ? { x: .1, y: .1, width: .4, height: .2 } : { x: .1, y: 120 / 720, width: .4, height: 48 / 720 }
    await page.addInitScript(({ key, settings }) => {
      localStorage.setItem(key, JSON.stringify({ version: 1, settings }))
    }, { key: SETTINGS_KEY, settings: { ...DEFAULT_SETTINGS, expIdleSec: 5, expDetectionMode: mode,
      monitors: DEFAULT_SETTINGS.monitors.map(m => ({ ...m, enabled: m.kind === 'exp', roi: m.kind === 'exp' ? roi : null })),
    } })
    await page.addInitScript(() => {
      const encode = HTMLCanvasElement.prototype.toDataURL
      window.__previewPngs = 0
      HTMLCanvasElement.prototype.toDataURL = function (...args) {
        if (args[0] === 'image/png') window.__previewPngs!++
        return encode.apply(this, args)
      }
    })
    await page.goto('/')
    await beginCapture(page)
    await drawExperience(page, '586,571,406,212,585 [67.391%]')
    const row = card(page, '경험치 변화')
    await expect(row.locator('.tiny-status')).toHaveText('숫자 감시 중', { timeout: 12000 })
    await expect(row.locator('.timer-digits')).toHaveText(/00:0[23]/)
    await page.evaluate(() => clearInterval(window.__experienceAnimation))
    await expect(row.locator('.tiny-status')).toHaveText('인식 실패', { timeout: 7000 })
    await expect(experienceLog(page)).toHaveCount(0)
    expect(await page.evaluate(() => window.__spoken)).toEqual([])
    await keepExperienceLive(page)
    await expect(row.locator('.timer-digits')).toHaveText(/00:0[45]/)
    await expect(experienceLog(page)).toHaveCount(0)
    expect(await page.evaluate(() => window.__previewPngs)).toBe(0)
    await row.locator('.monitor-name').click()
    await expect(row.getByRole('img', { name: '경험치 원본 인식 영역', exact: true })).toBeVisible()
    await row.locator('.monitor-name').click()
    await expect(experienceLog(page)).toHaveCount(1, { timeout: 8000 })
  })
}

test('numeric EXP inactivity stays visible without speaking when the browser blocks audio activation', async ({ page }) => {
  // The share button now attempts to unlock audio before opening the picker.
  await page.addInitScript(() => {
    AudioContext.prototype.resume = async () => { throw new DOMException('blocked', 'NotAllowedError') }
  })
  test.setTimeout(45_000)
  await mockCapture(page)
  await mockSpeech(page)
  await seedExperience(page)
  await page.goto('/')
  await beginCapture(page)
  await drawExperience(page, '586,571,406,212,585 [67.391%]')
  const exp = card(page, '경험치 변화')
  await expect(exp.getByTestId('experience-value')).toHaveText('586,571,406,212,585', { timeout: 25_000 })
  await expect(exp.getByText('알림 발생', { exact: true })).toBeVisible({ timeout: 9000 })
  expect(await page.evaluate(() => window.__spoken!.length)).toBe(0)
})

test('muted numeric EXP monitoring keeps visible alerts without speech', async ({ page }) => {
  test.setTimeout(45_000)
  await mockCapture(page)
  await mockSpeech(page)
  await seedExperience(page)
  await page.goto('/')
  await page.getByRole('button', { name: '소리 알림 활성화', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.__spoken!.length)).toBe(1)
  await page.getByRole('button', { name: '소리 끄기', exact: true }).click()
  await beginCapture(page)
  await drawExperience(page, '586,571,406,212,585 [67.391%]')
  const exp = card(page, '경험치 변화')
  await expect(exp.getByTestId('experience-value')).toHaveText('586,571,406,212,585', { timeout: 25_000 })
  await expect(exp.getByText('알림 발생', { exact: true })).toBeVisible({ timeout: 9000 })
  expect(await page.evaluate(() => window.__spoken!.length)).toBe(1)
})

test('EXP crop analysis failures stay explicit and never become inactivity alarms', async ({ page }) => {
  await mockCapture(page)
  await seedExperience(page)
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { value: function (this: HTMLCanvasElement, ...args: unknown[]) {
      const context = Reflect.apply(getContext, this, args)
      if (args[0] === '2d' && context) {
        context.getImageData = () => { throw new DOMException('EXP frame read blocked', 'SecurityError') }
      }
      return context
    } })
  })
  await page.goto('/')
  await beginCapture(page)
  const exp = card(page, '경험치 변화')
  await expect(exp.locator('.tiny-status')).toContainText('인식 실패', { timeout: 12_000 })
  await expect(exp.locator('.timer-digits')).toHaveText('--:--')
  await page.waitForTimeout(6000)
  await expect(experienceLog(page)).toHaveCount(0)
  await expect(exp.locator('.timer-digits')).toHaveText('--:--')
})

test('permission denial produces a clear recoverable message', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: async () => { throw new DOMException('Denied', 'NotAllowedError') } }))
  await page.goto('/')
  await page.getByRole('button', { name: '화면 공유 시작', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('공유가 취소되었거나 권한이 허용되지 않았습니다')
  await expect(page.getByRole('button', { name: '화면 공유 시작', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '공유 오류 닫기', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('settings modal traps focus, closes by Escape, and restores the trigger', async ({ page }) => {
  await page.goto('/')
  const trigger = page.getByRole('button', { name: '알림 설정 열기', exact: true })
  await trigger.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeFocused()
  await dialog.getByRole('button', { name: '완료', exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: '창 닫기', exact: true })).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.getByRole('button', { name: '완료', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('light theme uses readable type without desktop or mobile horizontal overflow', async ({ page }) => {
  await page.goto('/')
  const colors = await page.evaluate(() => ({ background: getComputedStyle(document.documentElement).backgroundColor, bodySize: parseFloat(getComputedStyle(document.body).fontSize) }))
  const channels = colors.background.match(/\d+/g)!.map(Number)
  expect(channels.slice(0, 3).every(value => value >= 240)).toBe(true)
  expect(colors.bodySize).toBeGreaterThanOrEqual(15)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  const timer = card(page, '부스터').locator('.timer-digits')
  const type = await timer.evaluate(element => {
    const style = getComputedStyle(element)
    return { size: parseFloat(style.fontSize), weight: Number(style.fontWeight) }
  })
  expect(type.size).toBeGreaterThanOrEqual(24)
  expect(type.weight).toBeGreaterThanOrEqual(700)
  for (const width of [1080, 1024, 900, 761, 760, 360]) {
    await page.setViewportSize({ width, height: 844 })
    // Each card clips its own content, so checking only the document misses hidden columns.
    const clipped = await page.locator('.main-shell, .module-panel, .monitor-item, .monitor-name > span')
      .evaluateAll(items => items.filter(item => item.scrollWidth > item.clientWidth + 1).map(item => item.className))
    expect(clipped, `Clipped content at ${width}px`).toEqual([])
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('heading', { name: '사냥에만 집중하세요.' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.getByRole('button', { name: '알림 설정 열기', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})


test('Rune synthetic diamond emits one Korean speech alert and rearms after absence and cooldown', async ({ page }) => {
  await mockCapture(page)
  await mockSpeech(page)
  await seedRegions(page)
  await page.goto('/')
  await page.getByRole('button', { name: '소리 알림 활성화', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.__spoken!.length)).toBe(1)
  await beginCapture(page)
  const rune = card(page, '룬')
  await expect(rune.locator('.timer-digits')).toHaveText('감시 중')
  await drawRuneFixture(page, 'diamond')
  await expect(rune.locator('.timer-digits')).toHaveText('발견')
  const firstDetection = Date.now()
  await expect(rune.getByText('룬 후보 감지', { exact: true })).toBeVisible()
  await expect(runeLog(page)).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => window.__spoken!.length)).toBe(2)
  expect(await page.evaluate(() => window.__spoken![1])).toMatchObject({ text: runeMessage, voiceURI: 'uri-sunhi' })
  await page.waitForTimeout(1250)
  await expect(runeLog(page)).toHaveCount(1)
  expect(await page.evaluate(() => window.__spoken!.length)).toBe(2)
  await changeFrame(page, '#111111')
  await expect(rune.locator('.timer-digits')).toHaveText('감시 중', { timeout: 4500 })
  await page.waitForTimeout(Math.max(0, 10_500 - (Date.now() - firstDetection)))
  await drawRuneFixture(page, 'diamond')
  await expect(runeLog(page)).toHaveCount(2)
  await expect.poll(() => page.evaluate(() => window.__spoken!.length)).toBe(3)
  await page.getByRole('button', { name: '공유 종료', exact: true }).click()
  await expect(rune.locator('.timer-digits')).toHaveText('대기')
})

test('Rune ignores out-of-ROI icons, solid squares, circles, and red annotation rectangles', async ({ page }) => {
  await mockCapture(page)
  await mockSpeech(page)
  await seedRegions(page)
  await page.goto('/')
  await beginCapture(page)
  const rune = card(page, '룬')
  await expect(rune.locator('.timer-digits')).toHaveText('감시 중')
  for (const kind of ['outside', 'square', 'circle', 'annotation'] as const) {
    await drawRuneFixture(page, kind)
    await page.waitForTimeout(1300)
    await expect(runeLog(page)).toHaveCount(0)
    await expect(rune.locator('.timer-digits')).toHaveText('감시 중')
  }
  expect(await page.evaluate(() => window.__spoken!.length)).toBe(0)
})

test('Rune toggle stops detection and mute preserves only visible synthetic-icon alerts', async ({ page }) => {
  await mockCapture(page)
  await mockSpeech(page)
  await seedRegions(page)
  await page.goto('/')
  await page.getByRole('button', { name: '소리 알림 활성화', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.__spoken!.length)).toBe(1)
  await page.getByRole('switch', { name: '룬 활성화', exact: true }).click()
  await beginCapture(page)
  await drawRuneFixture(page, 'diamond')
  await page.waitForTimeout(1300)
  await expect(card(page, '룬').locator('.timer-digits')).toHaveText('OFF')
  await expect(runeLog(page)).toHaveCount(0)
  expect(await page.evaluate(() => window.__spoken!.length)).toBe(1)
  await page.getByRole('button', { name: '소리 끄기', exact: true }).click()
  await page.getByRole('switch', { name: '룬 활성화', exact: true }).click()
  await expect(card(page, '룬').locator('.timer-digits')).toHaveText('발견')
  await expect(runeLog(page)).toHaveCount(1)
  expect(await page.evaluate(() => window.__spoken!.length)).toBe(1)
})

test('Rune analysis failure is explicit and never treated as a detected icon', async ({ page }) => {
  await mockCapture(page)
  await mockSpeech(page)
  await seedRegions(page)
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { value: function (this: HTMLCanvasElement, ...args: unknown[]) {
      const context = Reflect.apply(getContext, this, args)
      if (args[0] === '2d' && context) {
        context.getImageData = () => { throw new DOMException('Rune frame read blocked', 'SecurityError') }
      }
      return context
    } })
  })
  await page.goto('/')
  await beginCapture(page)
  const rune = card(page, '룬')
  await expect(rune.locator('.tiny-status')).toContainText('실패')
  await expect(runeLog(page)).toHaveCount(0)
  expect(await page.evaluate(() => window.__spoken!.length)).toBe(0)
  await page.getByRole('button', { name: '공유 종료', exact: true }).click()
  await expect(rune.locator('.timer-digits')).toHaveText('대기')
})

test('Rune icon size and matching threshold persist without changing other modules', async ({ page }) => {
  await page.goto('/')
  const before = await stored(page)
  const rune = card(page, '룬')
  await rune.getByRole('button', { name: '룬', exact: true }).click()
  await rune.getByRole('spinbutton', { name: '아이콘 최소 크기 (px)', exact: true }).fill('9')
  await rune.getByRole('spinbutton', { name: '아이콘 최대 크기 (px)', exact: true }).fill('28')
  await rune.getByRole('slider', { name: '일치 기준 (점)', exact: true }).fill('82')
  expect((await stored(page)).runeDetection).toMatchObject({ minSize: 9, maxSize: 28, minScore: .82 })
  await page.reload()
  await rune.getByRole('button', { name: '룬', exact: true }).click()
  await expect(rune.getByRole('spinbutton', { name: '아이콘 최소 크기 (px)', exact: true })).toHaveValue('9')
  await expect(rune.getByRole('spinbutton', { name: '아이콘 최대 크기 (px)', exact: true })).toHaveValue('28')
  await expect(rune.getByRole('slider', { name: '일치 기준 (점)', exact: true })).toHaveValue('82')
  const after = await stored(page)
  expect(after.monitors).toEqual(before.monitors)
  expect(after.volume).toBe(before.volume)
  expect(after.voiceURI).toBe(before.voiceURI)
})

test('Rune reappearance during cooldown does not repeat the previous icon alert', async ({ page }) => {
  await mockCapture(page)
  await seedRegions(page)
  await page.goto('/')
  await beginCapture(page)
  await drawRuneFixture(page, 'diamond')
  await expect(runeLog(page)).toHaveCount(1)
  await changeFrame(page, '#111111')
  await expect(card(page, '룬').locator('.timer-digits')).toHaveText('감시 중', { timeout: 4500 })
  await drawRuneFixture(page, 'diamond')
  await page.waitForTimeout(1300)
  await expect(runeLog(page)).toHaveCount(1)
})


test('changing EXP ROI during an actual OCR job ignores the old result and allows a clean retry', async ({ page }) => {
  test.setTimeout(60_000)
  await mockCapture(page)
  await seedExperience(page)
  await page.addInitScript(() => {
    const postMessage = Worker.prototype.postMessage
    window.__ocrRecognizePosts = 0
    Object.defineProperty(Worker.prototype, 'postMessage', { value: function (this: Worker, message: unknown, ...transfer: unknown[]) {
      if (typeof message === 'object' && message !== null && 'action' in message && message.action === 'recognize') {
        window.__ocrRecognizePosts! += 1
        // Delay delivery only: the unmodified local WASM engine still recognizes the frame.
        window.setTimeout(() => { Reflect.apply(postMessage, this, [message, ...transfer]) }, 1200)
        return
      }
      return Reflect.apply(postMessage, this, [message, ...transfer])
    } })
  })
  await page.goto('/')
  await beginCapture(page)
  await drawExperience(page, '9,007,199,254,740,992 [67.391%]')
  await expect.poll(() => page.evaluate(() => window.__ocrRecognizePosts!), { timeout: 25_000 }).toBeGreaterThan(0)
  await page.locator('.roi-chips').getByRole('button', { name: '경험치 변화', exact: true }).click()
  await page.getByRole('spinbutton', { name: 'ROI x (%)', exact: true }).fill('60')
  const exp = card(page, '경험치 변화')
  await expect(exp.getByTestId('experience-value')).toHaveText('--')
  await expect(exp.locator('.tiny-status')).toContainText('인식 실패', { timeout: 12_000 })
  await expect(exp.getByTestId('experience-value')).toHaveText('--')
  await expect(experienceLog(page)).toHaveCount(0)

  await page.getByRole('spinbutton', { name: 'ROI x (%)', exact: true }).fill('10')
  await exp.getByRole('button', { name: '경험치 변화', exact: true }).click()
  await exp.getByRole('button', { name: '숫자 인식 다시 시작', exact: true }).click()
  await expect(exp.getByTestId('experience-value')).toHaveText('9,007,199,254,740,992', { timeout: 25_000 })
  await expect(exp.locator('.tiny-status')).toContainText('숫자 감시 중')
  await expect(exp.locator('.timer-digits')).toHaveText(/^00:0[1-5]$/)
})

test('fatal OCR worker failure stays actionable after ROI edits and a new reader can recover', async ({ page }) => {
  test.setTimeout(60_000)
  await mockCapture(page)
  await seedExperience(page)
  await page.addInitScript(() => {
    const postMessage = Worker.prototype.postMessage
    let failFirstRecognition = true
    Object.defineProperty(Worker.prototype, 'postMessage', { value: function (this: Worker, message: unknown, ...transfer: unknown[]) {
      if (typeof message === 'object' && message !== null && 'action' in message && message.action === 'recognize' && failFirstRecognition) {
        failFirstRecognition = false
        throw new Error('Injected OCR worker transport failure')
      }
      return Reflect.apply(postMessage, this, [message, ...transfer])
    } })
  })
  await page.goto('/')
  await beginCapture(page)
  await drawExperience(page, '586,571,406,212,585 [67.391%]')
  const exp = card(page, '경험치 변화')
  await expect(exp.locator('.tiny-status')).toContainText('인식 실패', { timeout: 25_000 })
  await exp.getByRole('button', { name: '경험치 변화', exact: true }).click()
  const retry = exp.getByRole('button', { name: '숫자 인식 다시 시작', exact: true })
  await expect(retry).toBeEnabled()
  await page.locator('.roi-chips').getByRole('button', { name: '경험치 변화', exact: true }).click()
  await page.getByRole('spinbutton', { name: 'ROI y (%)', exact: true }).fill('11')
  await expect(exp.locator('.tiny-status')).toContainText('인식 실패')
  await expect(retry).toBeEnabled()
  await expect(exp.getByText('숫자 인식 모델 준비 중입니다. 처음 사용할 때는 잠시 걸릴 수 있어요.', { exact: true })).toHaveCount(0)
  await expect(exp.locator('.timer-digits')).toHaveText('--:--')
  await expect(experienceLog(page)).toHaveCount(0)
  await retry.click()
  await expect(exp.getByTestId('experience-value')).toHaveText('586,571,406,212,585', { timeout: 25_000 })
  await expect(exp.locator('.tiny-status')).toContainText('숫자 감시 중')
  await expect(exp.locator('.timer-digits')).toHaveText(/^00:0[1-5]$/)
})

// Synthetic reproduction of the dim rules visible in the reported OCR preview.
test('EXP reads the numeric row despite dim horizontal bar borders', async ({ page }) => {
  test.setTimeout(45_000)
  await mockCapture(page)
  await seedExperience(page)
  await page.goto('/')
  await beginCapture(page)
  await drawExperience(page, '589,962,353,423,949 [67.780%]', false, true)
  const exp = card(page, '경험치 변화')
  await expect(exp.getByTestId('experience-value')).toHaveText('589,962,353,423,949', { timeout: 25_000 })
  await expect(exp.locator('.tiny-status')).toContainText('숫자 감시 중')
})

test('Rune white-outlined violet marker without cyan emits one speech alert', async ({ page }) => {
  await mockCapture(page)
  await mockSpeech(page)
  await seedRegions(page)
  await page.goto('/')
  await page.getByRole('button', { name: '소리 알림 활성화', exact: true }).click()
  await beginCapture(page)
  await drawRuneFixture(page, 'violet')
  const rune = card(page, '룬')
  await expect(rune.locator('.timer-digits')).toHaveText('발견')
  await expect(runeLog(page)).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => window.__spoken!.filter(item => item.text === '룬 아이콘 후보가 감지되었습니다. 미니맵을 확인해 주세요.').length)).toBe(1)
  await page.waitForTimeout(1250)
  await expect(runeLog(page)).toHaveCount(1)
})

test('Rune with nearby purple map lines remains a separate marker and speaks only once', async ({ page }) => {
  await mockCapture(page)
  await mockSpeech(page)
  await seedRegions(page)
  await page.goto('/')
  const rune = card(page, '룬')
  await rune.getByRole('button', {name:'룬',exact:true}).click()
  await rune.getByLabel('룬 알림 소리').selectOption('speech')
  await rune.getByLabel('룬 읽어 줄 문구').fill('룬 떳어요')
  await rune.getByRole('button', {name:'소리 미리 듣기',exact:true}).click()
  await expect.poll(() => page.evaluate(() => window.__spoken!.length)).toBe(1)
  await page.evaluate(() => { window.__spoken = [] })
  await beginCapture(page)
  await drawRuneFixture(page, 'violet-near-map')
  await expect(rune.locator('.timer-digits')).toHaveText('발견')
  await expect(runeLog(page)).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => window.__spoken!.filter(item => item.text === '룬 떳어요').length)).toBe(1)
  await page.waitForTimeout(1250)
  await expect(runeLog(page)).toHaveCount(1)
})

// Narrow numeric/bar strips extracted from the user-provided reference video.
// No full game frames, character names or original video are distributed.
test('visual EXP auto-locates real video digits, alerts on a frozen number and resets on change', async ({ page }) => {
  test.setTimeout(40_000)
  await mockCapture(page)
  await mockSpeech(page)
  await page.addInitScript(({key, settings}) => {
    localStorage.setItem(key, JSON.stringify({version: 1, settings}))
  }, {key: SETTINGS_KEY, settings: {...DEFAULT_SETTINGS, expDetectionMode: 'visual', expIdleSec: 5,
    monitors: DEFAULT_SETTINGS.monitors.map(m => ({...m, audio: {sound: 'inherit', volume:1, voiceURI:'',speechText:''}, enabled: m.kind === 'exp', roi: null}))}})
  await page.route('**/experience-video-strips.png', route => route.fulfill({path: 'tests/fixtures/experience-video-strips.png', contentType: 'image/png'}))
  await page.goto('/')
  await page.getByRole('button', {name:'소리 알림 활성화', exact:true}).click()
  await beginCapture(page)
  await keepExperienceLive(page)
  const draw = async (index: number) => page.evaluate(async index => {
    const img = new Image(); img.src = '/experience-video-strips.png'; await img.decode()
    const capture = window.__capture!, ctx = capture.canvas.getContext('2d')!
    capture.canvas.width = 1920; capture.canvas.height = 1080
    ctx.fillStyle = '#111'; ctx.fillRect(0,0,1920,1080)
    ctx.drawImage(img,0,index*16,1920,16,0,1064,1920,16)
    capture.track.requestFrame?.()
  }, index)
  await draw(0)
  const exp = card(page, '경험치 변화')
  await expect(exp.locator('.tiny-status')).toContainText('숫자 감시 중', {timeout: 10_000})
  await draw(1)
  await expect(exp.getByText('알림 발생', {exact:true})).toBeVisible({timeout: 9000})
  await expect(experienceLog(page)).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => window.__spoken!.filter(item => item.text === '경험치 숫자가 5초 동안 변하지 않았습니다.').length)).toBe(1)
  await draw(4)
  await expect(exp.locator('.tiny-status')).toContainText('숫자 감시 중')
  await expect(exp.locator('.timer-digits')).toHaveText(/^00:0[1-5]$/)
  await draw(5)
  await expect(exp.locator('.tiny-status')).toContainText('인식 실패')
  await page.getByRole('button', {name:'기록 지우기',exact:true}).click()
  await page.waitForTimeout(5500)
  await expect(experienceLog(page)).toHaveCount(0)
})


test('reference-style region dialog preserves source coordinates through zoom and applies only on confirmation', async ({ page }) => {
  await mockCapture(page)
  await seedRegions(page)
  await page.goto('/')
  await beginCapture(page)
  const original = (await stored(page)).monitors[0].roi
  await card(page, '룬').locator('.roi-link').click()
  const dialog = page.getByRole('dialog', { name: '미니맵 영역 선택' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '선택 지우기', exact: true }).click()
  const image = dialog.getByTestId('region-image')
  let box = (await image.boundingBox())!
  await page.mouse.move(box.x + box.width * .2, box.y + box.height * .2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * .55, box.y + box.height * .6, {steps: 8})
  await page.mouse.up()
  await expect(dialog.getByRole('spinbutton', {name:'선택 width (%)', exact:true})).toHaveValue('35')
  expect((await stored(page)).monitors[0].roi).toEqual(original)
  await dialog.getByRole('button', {name:'확대',exact:true}).click()
  await expect(dialog.getByLabel('확대 배율', {exact:true})).toHaveText('125%')
  await expect(dialog.getByRole('spinbutton', {name:'선택 width (%)',exact:true})).toHaveValue('35')
  await dialog.getByRole('button', {name:'이동',exact:true}).click()
  box = (await image.boundingBox())!
  const x = box.x + box.width * .35, y = box.y + box.height * .35
  await page.mouse.move(x,y); await page.mouse.down()
  await page.mouse.move(x + box.width * .05,y + box.height * .05,{steps:5}); await page.mouse.up()
  await expect(dialog.getByRole('spinbutton', {name:'선택 x (%)',exact:true})).toHaveValue('25')
  const beforePan = (await image.boundingBox())!
  const viewport = (await dialog.locator('.region-viewport').boundingBox())!
  await page.mouse.move(viewport.x + viewport.width * .85, viewport.y + viewport.height * .8)
  await page.mouse.down(); await page.mouse.move(viewport.x + viewport.width * .85 - 40, viewport.y + viewport.height * .8 - 20,{steps:5}); await page.mouse.up()
  expect((await image.boundingBox())!.x).toBeCloseTo(beforePan.x - 40,0)
  await expect(dialog.getByRole('spinbutton', {name:'선택 x (%)',exact:true})).toHaveValue('25')
  const handle = dialog.locator('[data-corner="br"]')
  const corner = (await handle.boundingBox())!
  await page.mouse.move(corner.x + corner.width/2, corner.y + corner.height/2)
  await page.mouse.down(); await page.mouse.move(corner.x + corner.width/2 + beforePan.width * .05, corner.y + corner.height/2 + beforePan.height * .05,{steps:5}); await page.mouse.up()
  await expect(dialog.getByRole('spinbutton', {name:'선택 width (%)',exact:true})).toHaveValue('40')
  await dialog.getByRole('button', {name:'적용',exact:true}).click()
  await expect(dialog).toHaveCount(0)
  const roi = (await stored(page)).monitors[0].roi
  expect(roi.x).toBeCloseTo(.25,2); expect(roi.y).toBeCloseTo(.25,2)
  expect(roi.width).toBeCloseTo(.4,2); expect(roi.height).toBeCloseTo(.45,2)
  await card(page,'룬').locator('.roi-link').click()
  await dialog.getByRole('spinbutton', {name:'선택 x (%)',exact:true}).fill('10')
  await dialog.getByRole('button', {name:'취소',exact:true}).click()
  expect((await stored(page)).monitors[0].roi).toEqual(roi)
  await expect(page.getByText(/특수코어|특수 코어|스킬 알림/)).toHaveCount(0)
  await page.screenshot({path:'/tmp/maple-alert-rows.png',fullPage:true})
})

const manaMessage = '5초 동안 마나 소모가 없었습니다.'
const barRegion = { x: .25, y: .75, width: .25, height: 24 / 720 }

async function setupMana(page: Page, configured: boolean) {
  await mockCapture(page)
  await mockSpeech(page)
  await page.addInitScript(({ key, configured, roi, defaults }) => {
    if (localStorage.getItem(key)) return
    localStorage.setItem(key, JSON.stringify({ version: 1, settings: {
      ...defaults, huntMode: configured ? 'mana' : 'exp', manaRoi: configured ? roi : null,
      expIdleSec: 5, expDetectionMode: 'ocr',
      monitors: defaults.monitors.map(m => ({ ...m, enabled: m.kind === 'exp',
        roi: m.kind === 'exp' ? { x: .125, y: .5, width: .25, height: .0625 } : null,
        audio: { sound: 'speech', volume: 1, voiceURI: '', speechText: '' },
      })),
    } }))
  }, { key: SETTINGS_KEY, configured, roi: barRegion, defaults: DEFAULT_SETTINGS })
  await page.goto('/')
}

// Send distinct frames even when MP is stable. Animate a red HP bar outside the selection.
async function drawMana(page: Page, fill: number) {
  await page.evaluate(fill => {
    clearInterval(window.__manaAnimation)
    const { canvas, track } = window.__capture!
    const g = canvas.getContext('2d')!
    const draw = () => {
      g.fillStyle = '#151a22'; g.fillRect(0, 0, canvas.width, canvas.height)
      g.fillStyle = '#f84a5d'; g.fillRect(320, 510, 160 + Math.round(performance.now() / 10) % 160, 22)
      g.fillStyle = '#289af8'; g.fillRect(320, 540, fill, 24)
      g.font = 'bold 13px sans-serif'; g.fillStyle = '#ffffff'; g.fillText('MP     12,345 / 25,000', 326, 556)
      track.requestFrame?.()
    }
    draw()
    window.__manaAnimation = window.setInterval(draw, 100)
  }, fill)
}

// Compose the captured minute-label icons with the test's live EXP or MP row.
async function showHuntBuffs(page: Page, icons: 'potion' | 'union' | 'both' | 'none') {
  await page.evaluate(async icons => {
    const image = new Image()
    image.src = '/tests/fixtures/buff-minute-strip.png'
    await image.decode()
    const { canvas, track } = window.__capture!
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#111111'
    ctx.fillRect(760, 0, 500, 160)
    if (icons === 'potion' || icons === 'both') ctx.drawImage(image, 282, 110, 40, 40, 1042, 110, 40, 40)
    if (icons === 'union' || icons === 'both') ctx.drawImage(image, 442, 110, 40, 40, 1202, 110, 40, 40)
    track.requestFrame?.()
  }, icons)
}

test('MP hunting waits for either buff, even with both expiry alerts off, and rearms after loss', async ({ page }) => {
  test.setTimeout(55_000)
  await setupMana(page, true)
  const option = page.getByRole('switch', { name: '버프 활성화 중에만 알림' })
  const row = card(page, '마나 소모')
  const status = row.locator('.tiny-status')
  const alerts = () => page.evaluate(() => window.__spoken!.map(alert => alert.text))
  await expect(option).not.toBeChecked()
  await option.click()
  await page.reload()
  await expect(option).toBeChecked()
  await beginCapture(page)
  await keepExperienceLive(page)
  await page.evaluate(() => {
    const ctx = window.__capture!.canvas.getContext('2d')!
    ctx.fillStyle = '#289af8'
    ctx.fillRect(320, 540, 210, 24)
  })
  await expect(status).toHaveText('버프 대기 중')
  await page.waitForTimeout(5300)
  expect(await alerts()).toEqual([])
  await showHuntBuffs(page, 'potion')
  await expect(status).toHaveText('MP 감시 중', { timeout: 10000 })
  await expect(row.locator('.timer-digits')).toHaveText(/00:0[45]/)
  await expect(page.locator('.kind-buff .timer-digits')).toHaveText(['OFF', 'OFF'])
  await expect.poll(alerts, { timeout: 8000 }).toEqual([manaMessage])
  await showHuntBuffs(page, 'none')
  await expect(status).toHaveText('버프 대기 중')
  await expect(row.locator('.timer-digits')).toHaveText('--:--')
  await showHuntBuffs(page, 'union')
  await expect(status).toHaveText('MP 감시 중', { timeout: 10000 })
  await expect(row.locator('.timer-digits')).toHaveText(/00:0[45]/)
  expect(await alerts()).toEqual([manaMessage])
  await expect.poll(alerts, { timeout: 8000 }).toEqual([manaMessage, manaMessage])
  await page.getByRole('button', { name: '공유 종료' }).click()
  await beginCapture(page)
  await expect(status).toHaveText('버프 대기 중')
})

test('EXP hunting keeps the remaining buff, suppresses expiry on loss and can turn the condition off', async ({ page }) => {
  test.setTimeout(45_000)
  await mockCapture(page)
  await mockSpeech(page)
  await page.addInitScript(({ key, defaults }) => {
    if (localStorage.getItem(key)) return
    localStorage.setItem(key, JSON.stringify({ version: 1, settings: {
      ...defaults, huntRequiresBuff: true, expIdleSec: 5,
      monitors: defaults.monitors.map(m => ({ ...m, enabled: m.kind === 'exp' || m.kind === 'buff',
        audio: { sound: 'speech', volume: 1, voiceURI: '', speechText: '' },
        roi: m.kind === 'exp' ? { x: .1, y: .17, width: 370 / 1280, height: 26 / 720 } : null,
      })),
    } }))
  }, { key: SETTINGS_KEY, defaults: DEFAULT_SETTINGS })
  await page.goto('/')
  await beginCapture(page)
  await keepExperienceLive(page)
  await page.evaluate(async () => {
    const image = new Image()
    image.src = '/tests/fixtures/experience-single-digit.png'
    await image.decode()
    window.__capture!.canvas.getContext('2d')!.drawImage(image, 0, 0, 370, 26, 128, 122.4, 370, 26)
  })
  const row = card(page, '경험치 변화')
  const status = row.locator('.tiny-status')
  await showHuntBuffs(page, 'both')
  await expect(page.locator('.kind-buff .tiny-status')).toHaveText(['아이콘 감지됨', '아이콘 감지됨'], { timeout: 10000 })
  await expect(status).toHaveText('숫자 감시 중')
  await showHuntBuffs(page, 'union')
  await expect(row.locator('.timer-digits')).toHaveText('00:02')
  await expect(status).toHaveText('숫자 감시 중')
  await showHuntBuffs(page, 'none')
  await expect(status).toHaveText('버프 재확인 중')
  await expect(status).toHaveText('버프 대기 중')
  await expect(experienceLog(page)).toHaveCount(0)
  expect(await page.evaluate(() => window.__spoken)).toEqual([])
  const option = page.getByRole('switch', { name: '버프 활성화 중에만 알림' })
  await option.click()
  await expect(row.locator('.timer-digits')).toHaveText(/00:0[45]/)
  await expect(experienceLog(page)).toHaveCount(1, { timeout: 8000 })
  await page.reload()
  await expect(option).not.toBeChecked()
})

test('MP mode uses a manually drawn gauge and remembers it independently from the EXP region', async ({ page }) => {
  await setupMana(page, false)
  const modes = page.getByRole('group', { name: '사냥 멈춤 감지 방식' })
  const mp = modes.getByRole('button', { name: 'MP 소모' })
  const exp = modes.getByRole('button', { name: '경험치' })
  await expect(exp).toHaveAttribute('aria-pressed', 'true')
  await mp.click()
  const row = card(page, '마나 소모')
  await beginCapture(page)
  await drawMana(page, 230)
  await expect(row.locator('.timer-digits')).toHaveText('--:--')
  await row.getByRole('button', { name: 'MP 바 영역 선택' }).click()
  const dialog = page.getByRole('dialog', { name: 'MP 바 영역 선택' })
  await expect(dialog.getByRole('button', { name: '바 윗선 클릭' })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: '적용' })).toBeDisabled()
  const box = (await dialog.getByTestId('region-image').boundingBox())!
  await page.mouse.move(box.x + .249 * box.width, box.y + .748 * box.height)
  await page.mouse.down()
  await page.mouse.move(box.x + .501 * box.width, box.y + .785 * box.height, { steps: 4 })
  await page.mouse.up()
  await expect(dialog.locator('.region-summary').getByRole('status')).toContainText('파란 MP 바가 보입니다')
  await dialog.getByRole('button', { name: '적용' }).click()
  await expect(row.locator('.tiny-status')).toHaveText('MP 감시 중')
  const saved = await stored(page)
  expect(saved.manaRoi.x).toBeCloseTo(.25, 2)
  expect(saved.manaRoi.y).toBeCloseTo(.75, 2)
  expect(saved.monitors.find((m: {kind: string}) => m.kind === 'exp').roi.x).toBe(.125)
  await page.reload()
  await expect(mp).toHaveAttribute('aria-pressed', 'true')
  await expect(row.locator('.roi-link')).toHaveText('인식 영역 수정')
  await exp.click()
  await expect(card(page, '경험치 변화').locator('.roi-link')).toHaveText('인식 영역 수정')
  await mp.click()
  expect((await stored(page)).manaRoi).toEqual(saved.manaRoi)
  await row.locator('.monitor-name').click()
  await expect(row.getByText('경험치 영역 자동 찾기')).toHaveCount(0)
  await row.getByRole('button', { name: '영역 초기화' }).click()
  await expect(row.locator('.roi-link')).toHaveText('MP 바 영역 선택')
  expect((await stored(page)).manaRoi).toBeNull()
  expect((await stored(page)).monitors.find((m: {kind: string}) => m.kind === 'exp').roi.x).toBe(.125)
})

test('MP inactivity ignores recovery, alerts once, rearms on spend and pauses if the bar disappears', async ({ page }) => {
  await setupMana(page, true)
  await beginCapture(page)
  await drawMana(page, 190)
  const row = card(page, '마나 소모')
  const timer = row.locator('.timer-digits')
  const alerts = () => page.evaluate(() => window.__spoken!.map(x => x.text))
  await expect(row.locator('.tiny-status')).toHaveText('MP 감시 중')
  await expect(timer).toHaveText(/00:0[23]/)
  await drawMana(page, 280)
  await expect.poll(alerts, { timeout: 4200 }).toEqual([manaMessage])
  await expect(timer).toHaveText('00:00')
  await drawMana(page, 314)
  await row.locator('.monitor-name').click()
  const threshold = row.getByRole('spinbutton')
  await threshold.fill('6')
  await page.waitForTimeout(1300)
  await threshold.fill('5')
  await page.waitForTimeout(300)
  expect(await alerts()).toEqual([manaMessage])
  await drawMana(page, 260)
  await expect(timer).toHaveText(/00:0[45]/)
  await expect(row.locator('.experience-reading strong')).toHaveText(/\d/)
  await expect.poll(alerts, { timeout: 7000 }).toEqual([manaMessage, manaMessage])
  await drawMana(page, 220)
  await expect(timer).toHaveText(/00:0[45]/)
  await drawMana(page, 0)
  await expect(row.getByRole('status')).toContainText('보류')
  await expect(timer).toHaveText('--:--')
  await page.waitForTimeout(5200)
  expect(await alerts()).toEqual([manaMessage, manaMessage])
  await drawMana(page, 240)
  await expect(timer).toHaveText(/00:0[45]/)
  await page.getByRole('button', { name: '공유 종료', exact: true }).click()
  await expect(timer).toHaveText('--:--')
})

test('MP mode pauses on a stalled feed and switching modes cancels its deadline', async ({ page }) => {
  await setupMana(page, true)
  await beginCapture(page)
  await drawMana(page, 210)
  const row = card(page, '마나 소모')
  await expect(row.locator('.tiny-status')).toHaveText('MP 감시 중')
  await page.evaluate(() => clearInterval(window.__manaAnimation))
  await expect(row.getByRole('status')).toContainText('새 화면')
  await page.waitForTimeout(2300)
  expect(await page.evaluate(() => window.__spoken)).toEqual([])
  await drawMana(page, 180)
  await expect(row.locator('.timer-digits')).toHaveText(/00:0[45]/)
  await expect(row.locator('.experience-reading strong')).toHaveText('아직 없음')
  await row.getByRole('switch').click()
  await expect(row.locator('.timer-digits')).toHaveText('OFF')
  await page.locator('.hunt-mode').getByRole('button', { name: '경험치' }).click()
  await expect(card(page, '경험치 변화').locator('.timer-digits')).toHaveText('OFF')
  await page.waitForTimeout(5100)
  expect(await page.evaluate(() => window.__spoken)).toEqual([])
})

test('experience region dialog locates a floating bar by clicking its top line', async ({ page }) => {
  await mockCapture(page)
  await page.goto('/')
  await beginCapture(page)
  await page.evaluate(() => {
    const c = window.__capture!, ctx = c.canvas.getContext('2d')!
    ctx.fillStyle='#151e19';ctx.fillRect(0,0,1280,720)
    ctx.fillStyle='#b6e900';ctx.fillRect(10,550,1260,22)
    ctx.fillStyle='#ffffff';ctx.font='18px monospace';ctx.textBaseline='middle';ctx.fillText('589,962,353,423,949 [67.780%]',460,561)
    c.track.requestFrame?.()
  })
  await card(page,'경험치 변화').locator('.roi-link').click()
  const dialog = page.getByRole('dialog', {name:'경험치 바 영역 선택'})
  await expect(dialog.getByRole('button', {name:'바 윗선 클릭',exact:true})).toHaveAttribute('aria-pressed','true')
  const box = (await dialog.getByTestId('region-image').boundingBox())!
  await page.mouse.click(box.x + box.width*.5,box.y + box.height * (550/720))
  await expect(dialog.getByTestId('region-selection')).toBeVisible()
  await expect(dialog.getByRole('button', {name:'적용',exact:true})).toBeEnabled()
  const y = Number(await dialog.getByRole('spinbutton',{name:'선택 y (%)',exact:true}).inputValue())
  expect(y).toBeGreaterThan(74);expect(y).toBeLessThan(79)
  expect(Number(await dialog.getByRole('spinbutton',{name:'선택 width (%)',exact:true}).inputValue())).toBeGreaterThan(15)
  expect(Number(await dialog.getByRole('spinbutton',{name:'선택 height (%)',exact:true}).inputValue())).toBeGreaterThan(1.8)
  expect(Number(await dialog.getByRole('spinbutton',{name:'선택 x (%)',exact:true}).inputValue())).toBeLessThan(40)
  await page.screenshot({path:'/tmp/maple-bar-selector.png',fullPage:true})
  await dialog.getByRole('button', {name:'적용',exact:true}).click()
  expect((await stored(page)).monitors.find((m:{kind:string})=>m.kind==='exp').roi.height).toBeLessThan(.06)
})

test('region selector supports wheel zoom, keyboard focus and cancellation on a narrow screen', async ({ page }) => {
  await page.setViewportSize({width:390,height:844})
  await mockCapture(page)
  await seedRegions(page)
  await page.goto('/')
  await beginCapture(page)
  const original = (await stored(page)).monitors[0].roi
  const trigger = card(page,'룬').locator('.roi-link')
  await trigger.click()
  const dialog = page.getByRole('dialog',{name:'미니맵 영역 선택'})
  await expect(dialog).toBeFocused()
  const box = (await dialog.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(390)
  await dialog.locator('.region-viewport').hover()
  await page.mouse.wheel(0,-120)
  await expect(dialog.getByLabel('확대 배율',{exact:true})).toHaveText('110%')
  await dialog.getByRole('button',{name:'화면 맞춤',exact:true}).click()
  await expect(dialog.getByLabel('확대 배율',{exact:true})).toHaveText('100%')
  await dialog.getByRole('button',{name:'적용',exact:true}).focus()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button',{name:'영역 선택 창 닫기',exact:true})).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.getByRole('button',{name:'적용',exact:true})).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog.getByRole('button',{name:'적용',exact:true})).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
  expect((await stored(page)).monitors[0].roi).toEqual(original)
})


async function trackBellNotes(page: Page) {
  await page.addInitScript(() => {
    window.__tones = []
    window.__gainStages = []
    const createGain = AudioContext.prototype.createGain
    AudioContext.prototype.createGain = function () {
      const node = createGain.call(this)
      const stage = { param: node.gain, peak: 0 }
      window.__gainStages!.push(stage)
      const ramp = node.gain.linearRampToValueAtTime.bind(node.gain)
      node.gain.linearRampToValueAtTime = (value, when) => {
        stage.peak = value
        return ramp(value, when)
      }
      return node
    }
    const create = AudioContext.prototype.createOscillator
    AudioContext.prototype.createOscillator = function () {
      const node = create.call(this), start = node.start.bind(node)
      node.start = (when?:number) => { window.__tones!.push(node.frequency.value); start(when) }
      return node
    }
  })
}

async function bellLevels(page: Page) {
  return page.evaluate(() => {
    const [input, firstNote] = window.__gainStages!
    return { boost: input.param.value, peak: firstNote.peak }
  })
}

test('speech starts directly without tones even with the legacy cue enabled at full volume', async ({ page }) => {
  await mockSpeech(page)
  await trackBellNotes(page)
  await page.addInitScript(key => {
    if (!localStorage.getItem(key)) {
      localStorage.setItem(key, JSON.stringify({
        version: 1, audioVolumeVersion: 1,
        settings: { notificationSound: 'speech', volume: .6, alertBoost: 4, speechLeadIn: true, speechLeadInVolume: 1 },
      }))
    }
  }, SETTINGS_KEY)
  await page.goto('/')
  const open = page.getByRole('button', { name: '알림 설정 열기', exact: true })
  const dialog = page.getByRole('dialog')
  for (const reload of [false, true]) {
    if (reload) await page.reload()
    await open.click()
    await expect(dialog.getByText(/음성 앞 알림음/)).toHaveCount(0)
    const preview = dialog.getByRole('button', { name: '알림 소리 테스트', exact: true })
    // Check the same click task, before a delayed callback could run.
    const spoken = await preview.evaluate((button: HTMLButtonElement) => {
      button.click()
      return window.__spoken
    })
    expect(spoken).toMatchObject([{ volume: .6 }])
    expect(await page.evaluate(() => window.__tones)).toEqual([])
    expect(await stored(page)).not.toHaveProperty('speechLeadIn')
    expect(await stored(page)).not.toHaveProperty('speechLeadInVolume')
  }
})

test('independent sound settings preview the requested female rune phrase and two-note EXP bell and persist', async ({page}) => {
  await mockSpeech(page)
  await trackBellNotes(page)
  await page.goto('/')
  const rune = card(page,'룬'), exp = card(page,'경험치 변화')
  await rune.locator('.monitor-name').click()
  await expect(rune.getByLabel('룬 알림 소리',{exact:true})).toHaveValue('speech')
  await expect(rune.getByLabel('룬 읽어 줄 문구',{exact:true})).toHaveValue('룬 떳어요')
  await rune.getByRole('button',{name:'소리 미리 듣기',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>window.__spoken!.length)).toBe(1)
  expect(await page.evaluate(()=>window.__spoken![0])).toMatchObject({text:'룬 떳어요',voiceURI:'uri-sunhi'})
  expect(await page.evaluate(()=>window.__tones)).toEqual([])
  await exp.locator('.monitor-name').click()
  await expect(exp.getByLabel('경험치 변화 알림 소리',{exact:true})).toHaveValue('dingdong')
  await exp.getByRole('button',{name:'소리 미리 듣기',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>window.__tones!.length)).toBe(4)
  expect(await page.evaluate(()=>window.__tones)).toEqual([880,1760,659.25,1318.5])
  expect((await bellLevels(page)).boost).toBe(2)
  expect((await bellLevels(page)).peak).toBeCloseTo(.7)
  expect(await page.evaluate(()=>window.__spoken!.length)).toBe(1)
  await exp.getByLabel('경험치 변화 개별 음량',{exact:true}).evaluate((input:HTMLInputElement)=>{input.value='.35';input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}))})
  await exp.getByLabel('경험치 변화 알림 소리',{exact:true}).selectOption('silent')
  await expect(exp.getByRole('button',{name:'소리 미리 듣기',exact:true})).toBeDisabled()
  await page.reload()
  await exp.locator('.monitor-name').click()
  await expect(exp.getByLabel('경험치 변화 알림 소리',{exact:true})).toHaveValue('silent')
  await expect(exp.getByLabel('경험치 변화 개별 음량',{exact:true})).toHaveValue('0.35')
  await rune.locator('.monitor-name').click()
  await expect(rune.getByLabel('룬 알림 소리',{exact:true})).toHaveValue('speech')
  await expect(rune.getByLabel('룬 읽어 줄 문구',{exact:true})).toHaveValue('룬 떳어요')
})

test('real detections use rune speech and EXP dingdong independently and master mute suppresses both', async ({page}) => {
  test.setTimeout(45_000)
  await mockCapture(page)
  await mockSpeech(page)
  await trackBellNotes(page)
  await page.addInitScript(({key,settings})=>localStorage.setItem(key,JSON.stringify({version:1,settings})),{key:SETTINGS_KEY,settings:{...DEFAULT_SETTINGS,notificationSound:'chime',voiceURI:'uri-injoon',expIdleSec:5,
    monitors:DEFAULT_SETTINGS.monitors.map(m=>({...m,enabled:m.kind==='rune'||m.kind==='exp',roi:m.kind==='rune'?{x:.65,y:.1,width:.25,height:.25}:m.kind==='exp'?{x:.1,y:.17,width:.4,height:.06}:null}))}})
  await page.goto('/')
  await page.getByRole('button',{name:'소리 알림 활성화',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>window.__tones!.length)).toBe(3)
  expect((await bellLevels(page)).boost).toBe(2)
  await beginCapture(page)
  await page.evaluate(()=>{window.__tones=[];window.__gainStages=[]})
  await drawExperience(page,'589,962,353,423,949 [67.780%]')
  await page.evaluate(()=>{
    const capture=window.__capture!,ctx=capture.canvas.getContext('2d')!
    for(let y=-8;y<=8;y++)for(let x=-8;x<=8;x++){
      const distance=Math.abs(x)+Math.abs(y);if(distance>8)continue
      ctx.fillStyle=distance>=7?'#f5f5fb':'#ae53e3';ctx.fillRect(900+x,140+y,1,1)
    }
    capture.track.requestFrame?.()
  })
  await expect.poll(()=>page.evaluate(()=>window.__spoken!.length)).toBe(1)
  expect(await page.evaluate(()=>window.__spoken![0])).toMatchObject({text:'룬 떳어요',voiceURI:'uri-sunhi'})
  expect(await page.evaluate(()=>window.__tones)).toEqual([])
  const exp=card(page,'경험치 변화')
  await expect(exp.getByText('알림 발생',{exact:true})).toBeVisible({timeout:9000})
  await expect.poll(()=>page.evaluate(()=>window.__tones)).toEqual([880,1760,659.25,1318.5])
  expect(await page.evaluate(()=>window.__spoken!.length)).toBe(1)
  await page.evaluate(()=>{window.__tones=[]})
  await exp.locator('.monitor-name').click()
  await exp.getByLabel('경험치 변화 개별 음량',{exact:true}).evaluate((input:HTMLInputElement)=>{input.value='.6';input.dispatchEvent(new Event('input',{bubbles:true}))})
  await page.waitForTimeout(1000)
  expect(await page.evaluate(()=>window.__tones!.length)).toBe(0)
  await page.getByRole('button',{name:'소리 끄기',exact:true}).click()
  await drawExperience(page,'589,963,012,000,000 [67.780%]')
  await expect(exp.getByText('알림 발생',{exact:true})).toHaveCount(0)
  await expect(exp.getByText('알림 발생',{exact:true})).toBeVisible({timeout:9000})
  expect(await page.evaluate(()=>window.__tones!.length)).toBe(0)
  expect(await page.evaluate(()=>window.__spoken!.length)).toBe(1)
})

test('buff matcher distinguishes supplied potion and union icons and the digit model reads the reference countdown',async({page})=>{
  await page.route('**/buff-minute-strip.png',r=>r.fulfill({path:'tests/fixtures/buff-minute-strip.png',contentType:'image/png'}))
  await page.route('**/buff-seconds-strip.png',r=>r.fulfill({path:'tests/fixtures/buff-seconds-strip.png',contentType:'image/png'}))
  await page.goto('/')
  const result=await page.evaluate(async()=>{
    // Real, cropped reference frames; no fabricated confidence or OCR result.
    const {matchBuffs,recognizeBuffDigits}=await import('/src/lib/'+'buffs.ts') as typeof import('../src/lib/buffs')
    const {BUFF_DIGIT_MODEL}=await import('/src/lib/'+'buffDigitModel.ts') as typeof import('../src/lib/buffDigitModel')
    const load=async(url:string)=>{const img=new Image();img.src=url;await img.decode();return img}
    const template=await load('/src/assets/buff-targets.png'),minutes=await load('/buff-minute-strip.png'),seconds=await load('/buff-seconds-strip.png')
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d')!
    canvas.width=template.width;canvas.height=template.height;ctx.drawImage(template,0,0);const model=ctx.getImageData(0,0,canvas.width,canvas.height)
    const matches=[]
    for(let n=0;n<3;n++){canvas.width=500;canvas.height=160;ctx.drawImage(minutes,0,n*160,500,160,0,0,500,160);{const frame=ctx.getImageData(0,0,500,160),found=matchBuffs(frame,model);matches.push(found.map(item=>({...item,seconds:recognizeBuffDigits(frame,item,BUFF_DIGIT_MODEL)?.number??null})))}}
    const readings=[]
    for(let n=0;n<13;n++){canvas.width=44;canvas.height=44;ctx.drawImage(seconds,n*44,0,44,44,0,0,44,44);readings.push(recognizeBuffDigits(ctx.getImageData(0,0,44,44),{x:0,y:0,size:44},BUFF_DIGIT_MODEL)?.number??null)}
    return {matches,readings}
  })
  for(const matches of result.matches){
    expect(matches.map(m=>m.target)).toEqual(['potion','union-wealth'])
    expect(Math.abs(matches[0].x-287)).toBeLessThan(6)
    expect(Math.abs(matches[1].x-447)).toBeLessThan(6)
    expect(matches.every(item=>item.seconds===null)).toBe(true)
  }
  expect(result.readings).toEqual([60,53,46,39,32,25,18,11,9,8,7,6,5])
})

test('two tracked buffs six seconds apart share one alert and losing the shared source suppresses further alerts',async({page})=>{
  test.setTimeout(40_000)
  await mockCapture(page);await mockSpeech(page)
  await page.addInitScript(({key,settings})=>localStorage.setItem(key,JSON.stringify({version:1,settings})),{key:SETTINGS_KEY,settings:{...DEFAULT_SETTINGS,monitors:DEFAULT_SETTINGS.monitors.map(m=>({...m,enabled:m.kind==='buff'}))}})
  await page.goto('/')
  await page.getByRole('button',{name:'소리 알림 활성화',exact:true}).click()
  await page.getByRole('switch', { name: '인식 오류 자동 기록' }).click()
  await beginCapture(page)
  await page.evaluate(async()=>{
    const {BUFF_DIGIT_MODEL}=await import('/src/lib/'+'buffDigitModel.ts') as typeof import('../src/lib/buffDigitModel')
    const sprite=new Image();sprite.src='/src/assets/buff-targets.png';await sprite.decode()
    const capture=window.__capture!,ctx=capture.canvas.getContext('2d')!,start=Date.now()
    const draw=()=>{
      ctx.fillStyle='#151e19';ctx.fillRect(0,0,1280,720)
      for(const [index,x,initial] of [[0,900,14],[1,1040,20]]){
        const seconds=Math.max(0,initial-Math.floor((Date.now()-start)/1000)),y=80
        ctx.imageSmoothingEnabled=false;ctx.drawImage(sprite,index*32,0,32,32,x,y,44,44)
        // A real seconds display replaces the old white minute counter.
        ctx.fillStyle='#181818';ctx.fillRect(x,y+27,20,17);ctx.fillRect(x+7,y+13,32,19)
        const digits=String(seconds).split('').map(digit=>BUFF_DIGIT_MODEL.find(m=>m.digit===digit)!)
        const widths=digits.map(d=>Math.round(d.aspect*14));let left=x+22-(widths.reduce((a,b)=>a+b,0)+(digits.length-1)*3)/2
        for(let d=0;d<digits.length;d++){
          const model=digits[d],width=widths[d];ctx.fillStyle='#dce489'
          for(let gy=0;gy<14;gy++)for(let gx=0;gx<width;gx++)if(model.mask[Math.floor((gy+.5)*16/14)*10+Math.min(9,Math.floor((gx+.5)*10/width))])ctx.fillRect(Math.round(left)+gx,y+16+gy,1,1)
          left+=width+3
        }
      }
      capture.track.requestFrame?.()
    }
    draw();window.__experienceAnimation=window.setInterval(draw,180)
  })

  const potion=card(page,'비약'),union=card(page,'유니온의 부')
  await expect(potion.locator('.timer-digits')).toHaveText(/^00:/,{timeout:15000})
  await expect(union.locator('.timer-digits')).toHaveText(/^00:/,{timeout:15000})
  const grouped=page.locator('.activity-row').filter({hasText:'비약, 유니온의 부 곧 종료됩니다.'})
  await expect(grouped).toHaveCount(1,{timeout:15000})
  await expect.poll(()=>page.evaluate(()=>window.__spoken!.filter(item=>item.text==='버프 끝나가요').length)).toBe(1)
  await expect(page.getByRole('button', { name: '기록 1건' })).toBeEnabled()
  await page.getByRole('button', { name: '기록 1건' }).click()
  const alertEntry = page.locator('.buff-record-list li').filter({ hasText: '종료 알림' })
  await expect(alertEntry).toHaveCount(1)
  await expect(alertEntry.locator('.buff-record-target strong')).toHaveText(['비약', '유니온의 부'])
  await expect(alertEntry.locator('canvas')).toHaveCount(4)
  // Wait past the later buff's own warning to catch a duplicate even if it has a different log entry.
  await page.waitForTimeout(7500)
  expect(await page.evaluate(()=>window.__spoken!.filter(item=>item.text==='버프 끝나가요').length)).toBe(1)
  await expect(grouped).toHaveCount(1)
  await page.getByRole('button',{name:'공유 종료',exact:true}).click()
  await expect(potion.locator('.timer-digits')).toHaveText('--:--')
  await page.waitForTimeout(1200)
  await expect(grouped).toHaveCount(1)
})

test('potion detection recovers from a failed buff worker without restarting sharing', async ({ page }) => {
  await mockCapture(page)
  await page.addInitScript(({ key, settings }) => localStorage.setItem(key, JSON.stringify({ version: 1, settings })), {
    key: SETTINGS_KEY,
    settings: { ...DEFAULT_SETTINGS, soundEnabled: false, monitors: [
      ...DEFAULT_SETTINGS.monitors.filter(m => m.buffTarget !== 'potion').map(m => ({ ...m, enabled: false })),
      { id: 'potion-retry', name: '비약', kind: 'buff', buffTarget: 'potion', enabled: true,
        roi: { x: .5, y: 0, width: .5, height: .5 }, durationSec: 60, warnBeforeSec: 10 },
    ] },
  })
  await page.route('**/buffWorker.ts*', route => route.abort(), { times: 1 })
  await page.goto('/')
  await beginCapture(page)
  const potion = card(page, '비약')
  await expect(potion).toContainText('분석 실패 · 알림 보류')
  await page.evaluate(async () => {
    const { canvas, track } = window.__capture!
    const image = new Image()
    image.src = '/tests/fixtures/buff-potion-seconds.png'
    await image.decode()
    canvas.width = 1376
    canvas.height = 776
    canvas.getContext('2d')!.drawImage(image, 0, 0, 688, 388, 688, 0, 688, 388)
    track.requestFrame?.()
  })
  await expect(potion.locator('.timer-digits')).toHaveText('29초', { timeout: 10_000 })
  await expect(page.locator('.activity-row').filter({ hasText: '곧 종료됩니다.' })).toHaveCount(0)
  await page.getByRole('button', { name: '공유 종료', exact: true }).click()
})

test('recorded yellow mm:ss overlays identify the potion and exclude a different emblem',async({page})=>{
  await mockCapture(page);await mockSpeech(page)
  await page.addInitScript(({key,settings})=>localStorage.setItem(key,JSON.stringify({version:1,settings})),{key:SETTINGS_KEY,settings:{...DEFAULT_SETTINGS,monitors:DEFAULT_SETTINGS.monitors.map(m=>({...m,enabled:m.kind==='buff'}))}})
  await page.goto('/')
  await beginCapture(page)
  await page.evaluate(async()=>{
    const capture=window.__capture!,ctx=capture.canvas.getContext('2d')!,video=document.createElement('video')
    video.src='/tests/fixtures/buff-overlaid-minutes.webm';video.muted=true
    await video.play()
    const draw=()=>{ctx.fillStyle='#151e19';ctx.fillRect(0,0,1280,720);ctx.drawImage(video,700,80);capture.track.requestFrame?.();if(!video.ended)requestAnimationFrame(draw)}
    draw()
  })
  const potion=card(page,'비약'),union=card(page,'유니온의 부')
  await expect(potion.getByText('아이콘 감지됨',{exact:true})).toBeVisible()
  await expect(union.getByText('아이콘 감지됨',{exact:true})).toHaveCount(0)
  await expect(potion.locator('.timer-digits')).toHaveText(/^9:[12]\d$/)
  await expect(union.locator('.timer-digits')).toHaveText('--:--')
  await expect(potion.locator('.timer-digits')).toHaveText(/^9:1[2-6]$/,{timeout:9000})
  await expect(union.locator('.timer-digits')).toHaveText('--:--')
  await expect(potion.getByText(/59초 이하에서 종료 추적/)).toBeVisible()
  await expect(page.locator('.activity-row').filter({hasText:'곧 종료됩니다.'})).toHaveCount(0)
  await page.getByRole('button',{name:'공유 종료',exact:true}).click()
  await expect(potion.locator('.timer-digits')).toHaveText('--:--')
})

test('recorded white-black-violet rune appearance emits the requested speech once',async({page})=>{
  await mockCapture(page);await mockSpeech(page)
  await page.addInitScript(({key,settings})=>localStorage.setItem(key,JSON.stringify({version:1,settings})),{key:SETTINGS_KEY,settings:{...DEFAULT_SETTINGS,monitors:DEFAULT_SETTINGS.monitors.map(m=>({...m,enabled:m.kind==='rune',roi:m.kind==='rune'?{x:150/1280,y:80/720,width:366/1280,height:248/720}:null}))}})
  await page.goto('/')
  const rune=card(page,'룬')
  await rune.getByRole('button',{name:'룬',exact:true}).click()
  await rune.getByRole('button',{name:'소리 미리 듣기',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>window.__spoken!.length)).toBe(1)
  await page.evaluate(()=>{window.__spoken=[]})
  await beginCapture(page)
  await page.evaluate(async()=>{
    const capture=window.__capture!,ctx=capture.canvas.getContext('2d')!,video=document.createElement('video')
    video.src='/tests/fixtures/rune-recorded-minimap.webm';video.muted=true;await video.play()
    const draw=()=>{ctx.fillStyle='#151e19';ctx.fillRect(0,0,1280,720);ctx.drawImage(video,150,80);capture.track.requestFrame?.();if(!video.ended)requestAnimationFrame(draw)}
    draw()
  })
  await expect(rune.locator('.timer-digits')).toHaveText('감시 중')
  await expect(runeLog(page)).toHaveCount(0)
  await expect(rune.locator('.timer-digits')).toHaveText('발견',{timeout:10000})
  await expect(runeLog(page)).toHaveCount(1)
  await expect.poll(()=>page.evaluate(()=>window.__spoken!.map(u=>u.text))).toEqual(['룬 떳어요'])
  await page.waitForTimeout(1500)
  await expect(runeLog(page)).toHaveCount(1)
  await page.getByRole('button',{name:'공유 종료',exact:true}).click()
  await expect(rune.locator('.timer-digits')).toHaveText('대기')
})


test('standalone bells retain their saved boost and switching back to speech adds no bell', async ({ page }) => {
  await mockSpeech(page)
  await trackBellNotes(page)
  await page.goto('/')
  const open = page.getByRole('button', { name: '알림 설정 열기', exact: true })
  const dialog = page.getByRole('dialog')
  const boost = dialog.getByLabel('벨소리 추가 증폭', { exact: true })
  const sound = dialog.getByLabel('알림 방식', { exact: true })
  const preview = dialog.getByRole('button', { name: '알림 소리 테스트', exact: true })
  await open.click()
  await expect(boost).toHaveValue('2')
  await boost.fill('4')
  await sound.selectOption('chime')
  await page.reload()
  await open.click()
  await expect(boost).toHaveValue('4')
  await preview.click()
  await expect.poll(() => page.evaluate(() => window.__tones!.length)).toBe(3)
  expect((await bellLevels(page)).boost).toBe(4)
  await sound.selectOption('speech')
  await page.evaluate(() => { window.__tones = [] })
  await preview.click()
  expect(await page.evaluate(() => window.__spoken!.length)).toBe(1)
  expect(await page.evaluate(() => window.__tones)).toEqual([])
})

test('recorded absent union never identifies or alerts while an active potion with white minutes stays waiting',async({page})=>{
  await mockCapture(page)
  await page.addInitScript(({key,settings})=>localStorage.setItem(key,JSON.stringify({version:1,settings})),{key:SETTINGS_KEY,settings:{...DEFAULT_SETTINGS,monitors:DEFAULT_SETTINGS.monitors.map(m=>({...m,enabled:m.kind==='buff'}))}})
  await page.goto('/')
  await beginCapture(page)
  await page.evaluate(async()=>{
    const state=window as unknown as {unionFalseDetections:number;unionObserver:MutationObserver}
    state.unionFalseDetections=0
    state.unionObserver=new MutationObserver(()=>{
      for(const row of document.querySelectorAll('.kind-buff'))if(row.querySelector('.monitor-name')?.textContent==='유니온의 부'&&row.textContent?.includes('아이콘 감지됨'))state.unionFalseDetections++
    })
    state.unionObserver.observe(document.querySelector('.modules-column')!,{subtree:true,childList:true,characterData:true})
    const capture=window.__capture!,ctx=capture.canvas.getContext('2d')!,video=document.createElement('video')
    capture.canvas.width=1920;capture.canvas.height=1080
    video.src='/tests/fixtures/buff-union-absent.webm';video.muted=true;await video.play()
    const draw=()=>{ctx.fillStyle='#151e19';ctx.fillRect(0,0,1920,1080);ctx.drawImage(video,980,0);capture.track.requestFrame?.();if(!video.ended)requestAnimationFrame(draw)}
    draw()
  })
  const potion=card(page,'비약'),union=card(page,'유니온의 부')
  await expect(potion.getByText('아이콘 감지됨',{exact:true})).toBeVisible({timeout:10000})
  await expect(potion.getByText('분 단위 표시 확인 · 마지막 59초 대기',{exact:true})).toBeVisible()
  await page.waitForTimeout(6500)
  expect(await page.evaluate(()=>(window as unknown as {unionFalseDetections:number}).unionFalseDetections)).toBe(0)
  await expect(union.getByText('아이콘 감지됨',{exact:true})).toHaveCount(0)
  await expect(page.locator('.activity-row').filter({hasText:'곧 종료됩니다.'})).toHaveCount(0)
  await expect(potion.locator('.timer-digits')).toHaveText('--:--')
  await page.getByRole('button',{name:'공유 종료',exact:true}).click()
})

test('recorded covered potion survives row reordering without inventing union or an early expiry alert',async({page})=>{
  test.setTimeout(40000)
  await mockCapture(page)
  await page.addInitScript(({key,settings})=>localStorage.setItem(key,JSON.stringify({version:1,settings})),{key:SETTINGS_KEY,settings:{...DEFAULT_SETTINGS,monitors:DEFAULT_SETTINGS.monitors.map(m=>({...m,enabled:m.kind==='buff'}))}})
  await page.goto('/')
  await beginCapture(page)
  await page.evaluate(async()=>{
    const state=window as unknown as {unionFalseDetections:number;unionObserver:MutationObserver}
    state.unionFalseDetections=0
    state.unionObserver=new MutationObserver(()=>{
      for(const row of document.querySelectorAll('.kind-buff'))if(row.querySelector('.monitor-name')?.textContent==='유니온의 부'&&row.textContent?.includes('아이콘 감지됨'))state.unionFalseDetections++
    })
    state.unionObserver.observe(document.querySelector('.modules-column')!,{subtree:true,childList:true,characterData:true})
    const capture=window.__capture!,ctx=capture.canvas.getContext('2d')!,video=document.createElement('video')
    capture.canvas.width=2048;capture.canvas.height=1080
    video.src='/tests/fixtures/buff-obscured-countdown.webm';video.muted=true;await video.play()
    const draw=()=>{ctx.fillStyle='#151e19';ctx.fillRect(0,0,2048,1080);ctx.drawImage(video,1024,0);capture.track.requestFrame?.();if(!video.ended)requestAnimationFrame(draw)}
    draw()
  })
  const potion=card(page,'비약'),union=card(page,'유니온의 부')
  await expect(potion.getByText('아이콘 감지됨',{exact:true})).toBeVisible({timeout:10000})
  await expect(potion.locator('.timer-digits')).toHaveText(/2:[45]\d/,{timeout:10000})
  await page.waitForTimeout(4500)
  await expect(potion.locator('.timer-digits')).toHaveText(/2:[34]\d/)
  expect(await page.evaluate(()=>(window as unknown as {unionFalseDetections:number}).unionFalseDetections)).toBe(0)
  await expect(union.getByText('아이콘 감지됨',{exact:true})).toHaveCount(0)
  await expect(page.locator('.activity-row').filter({hasText:'곧 종료됩니다.'})).toHaveCount(0)
  await page.getByRole('button',{name:'공유 종료',exact:true}).click()
})

for(const sound of ['speech','dingdong'] as const){
  test(`sharing silently activates ${sound} alerts without a separate sound button`,async({page})=>{
    await mockCapture(page);await mockSpeech(page);await trackBellNotes(page)
    await seedRegions(page)
    await page.addInitScript(({key,sound})=>{
      const saved=JSON.parse(localStorage.getItem(key)!)
      saved.settings.monitors=saved.settings.monitors.map((m:{kind:string})=>({...m,enabled:m.kind==='rune',audio:{sound,volume:1,voiceURI:'',speechText:'룬 떳어요'}}))
      localStorage.setItem(key,JSON.stringify(saved))
      const resume=AudioContext.prototype.resume
      ;(window as unknown as {audioPreparationGestures:boolean[]}).audioPreparationGestures=[]
      AudioContext.prototype.resume=function(){
        ;(window as unknown as {audioPreparationGestures:boolean[]}).audioPreparationGestures.push(navigator.userActivation.isActive)
        return resume.call(this)
      }
    },{key:SETTINGS_KEY,sound})
    await page.goto('/')
    await beginCapture(page)
    await expect(page.getByRole('button',{name:'소리 끄기',exact:true})).toBeVisible()
    expect(await page.evaluate(()=>(window as unknown as {audioPreparationGestures:boolean[]}).audioPreparationGestures)).toEqual([true])
    expect(await page.evaluate(()=>window.__spoken)).toEqual([])
    expect(await page.evaluate(()=>window.__tones)).toEqual([])
    await drawRuneFixture(page,'diamond')
    await expect(runeLog(page)).toHaveCount(1)
    if(sound==='speech')await expect.poll(()=>page.evaluate(()=>window.__spoken!.map(u=>u.text))).toEqual(['룬 떳어요'])
    else {
      await expect.poll(()=>page.evaluate(()=>window.__tones)).toEqual([880,1760,659.25,1318.5])
      expect(await page.evaluate(()=>window.__spoken)).toEqual([])
    }
    await page.getByRole('button',{name:'공유 종료',exact:true}).click()
  })
}

test('sharing preserves a saved mute setting while preparing audio',async({page})=>{
  await mockCapture(page);await mockSpeech(page);await trackBellNotes(page);await seedRegions(page)
  await page.addInitScript(key=>{
    const saved=JSON.parse(localStorage.getItem(key)!);saved.settings.soundEnabled=false;localStorage.setItem(key,JSON.stringify(saved))
  },SETTINGS_KEY)
  await page.goto('/')
  await beginCapture(page)
  await expect(page.getByRole('button',{name:'소리 켜기',exact:true})).toBeVisible()
  await drawRuneFixture(page,'diamond')
  await expect(runeLog(page)).toHaveCount(1)
  await page.waitForTimeout(1400)
  expect(await page.evaluate(()=>window.__spoken)).toEqual([])
  expect(await page.evaluate(()=>window.__tones)).toEqual([])
  expect((await stored(page)).soundEnabled).toBe(false)
})

test('a single changed EXP digit resets visual inactivity before expiry without a percentage change',async({page})=>{
  test.setTimeout(25000)
  await mockCapture(page);await mockSpeech(page)
  await page.addInitScript(({key,settings})=>localStorage.setItem(key,JSON.stringify({version:1,settings})),{key:SETTINGS_KEY,settings:{...DEFAULT_SETTINGS,expDetectionMode:'visual',expIdleSec:5,monitors:DEFAULT_SETTINGS.monitors.map(m=>({...m,enabled:m.kind==='exp',roi:m.kind==='exp'?{x:.1,y:.17,width:370/1280,height:26/720}:null}))}})
  await page.goto('/')
  await beginCapture(page)
  await keepExperienceLive(page)
  const draw=async(n:number)=>page.evaluate(async n=>{
    const image=new Image();image.src='/tests/fixtures/experience-single-digit.png';await image.decode()
    const capture=window.__capture!,ctx=capture.canvas.getContext('2d')!
    ctx.drawImage(image,0,n*26,370,26,128,122.4,370,26);capture.track.requestFrame?.()
  },n)
  await draw(0)
  const exp=card(page,'경험치 변화')
  await expect(exp.locator('.tiny-status')).toContainText('숫자 감시 중')
  await page.waitForTimeout(3000)
  await draw(1)
  await expect(exp.locator('.timer-digits')).toHaveText(/^00:0[45]$/)
  await page.waitForTimeout(1400)
  await expect(experienceLog(page)).toHaveCount(0)
  await expect(experienceLog(page)).toHaveCount(1,{timeout:6000})
  await page.getByRole('button',{name:'공유 종료',exact:true}).click()
})

test('recorded EXP changes keep monitoring active while confirmations suppress premature alerts',async({page})=>{
  test.setTimeout(30000)
  await mockCapture(page)
  await page.addInitScript(({key,settings})=>localStorage.setItem(key,JSON.stringify({version:1,settings})),{key:SETTINGS_KEY,settings:{...DEFAULT_SETTINGS,expDetectionMode:'visual',expIdleSec:5,monitors:DEFAULT_SETTINGS.monitors.map(m=>({...m,enabled:m.kind==='exp',roi:m.kind==='exp'?{x:128/1280,y:120/720,width:380/1280,height:30/720}:null}))}})
  await page.goto('/')
  await beginCapture(page)
  await keepExperienceLive(page)
  await page.evaluate(async()=>{
    const capture=window.__capture!,ctx=capture.canvas.getContext('2d')!,video=document.createElement('video')
    const state=window as unknown as {expVideoEnded:boolean;expStatuses:string[]}
    state.expVideoEnded=false;state.expStatuses=[]
    video.src='/tests/fixtures/experience-flicker.webm';video.muted=true;await video.play()
    video.onended=()=>{state.expVideoEnded=true}
    const draw=()=>{ctx.drawImage(video,128,120);capture.track.requestFrame?.();if(!video.ended)requestAnimationFrame(draw)}
    draw()
  })
  const exp=card(page,'경험치 변화')
  await expect(exp.locator('.tiny-status')).toContainText('숫자 감시 중')
  await page.evaluate(()=>{
    const row=document.querySelector('.kind-exp')!
    const observer=new MutationObserver(()=>{
      const text=row.querySelector('.tiny-status')?.textContent??''
      ;(window as unknown as {expStatuses:string[]}).expStatuses.push(text)
    })
    observer.observe(row,{subtree:true,childList:true,characterData:true})
  })
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {expVideoEnded:boolean}).expVideoEnded),{timeout:12000}).toBe(true)
  expect(await page.evaluate(()=>(window as unknown as {expStatuses:string[]}).expStatuses.filter(text=>!text.includes('숫자 감시 중')))).toEqual([])
  await expect(experienceLog(page)).toHaveCount(0)
  // The recording ends with a genuine frozen value: monitoring must still alert.
  await expect(experienceLog(page)).toHaveCount(1,{timeout:7000})
  await page.getByRole('button',{name:'공유 종료',exact:true}).click()
})

test('recorded small Union stays identified through the clip and clears when the shared icon disappears',async({page})=>{
  test.setTimeout(35000)
  await mockCapture(page)
  await page.addInitScript(({key,settings})=>localStorage.setItem(key,JSON.stringify({version:1,settings})),{key:SETTINGS_KEY,settings:{...DEFAULT_SETTINGS,monitors:DEFAULT_SETTINGS.monitors.map(m=>({...m,enabled:m.kind==='buff'}))}})
  await page.goto('/')
  await beginCapture(page)
  await page.evaluate(async()=>{
    const state=window as unknown as {unionVideoEnded:boolean;unionStatuses:string[]}
    state.unionVideoEnded=false;state.unionStatuses=[]
    const capture=window.__capture!,ctx=capture.canvas.getContext('2d')!,video=document.createElement('video')
    capture.canvas.width=1376;capture.canvas.height=776
    video.src='/tests/fixtures/buff-union-small.webm';video.muted=true;await video.play()
    video.onended=()=>{state.unionVideoEnded=true}
    const draw=()=>{ctx.fillStyle='#151e19';ctx.fillRect(0,0,1376,776);ctx.drawImage(video,688,0);capture.track.requestFrame?.();if(!video.ended)requestAnimationFrame(draw)}
    draw()
  })
  const union=card(page,'유니온의 부')
  await expect(union.getByText('아이콘 감지됨',{exact:true})).toBeVisible({timeout:10000})
  await expect(union.getByText('분 단위 표시 확인 · 마지막 59초 대기',{exact:true})).toBeVisible()
  await page.evaluate(()=>{
    const row=[...document.querySelectorAll('.kind-buff')].find(row=>row.querySelector('.monitor-name')?.textContent==='유니온의 부')!
    const observer=new MutationObserver(()=>{
      ;(window as unknown as {unionStatuses:string[]}).unionStatuses.push(row.querySelector('.tiny-status')?.textContent??'')
    })
    observer.observe(row,{subtree:true,childList:true,characterData:true})
  })
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {unionVideoEnded:boolean}).unionVideoEnded),{timeout:12000}).toBe(true)
  expect(await page.evaluate(()=>(window as unknown as {unionStatuses:string[]}).unionStatuses.filter(text=>text!=='아이콘 감지됨'))).toEqual([])
  await expect(page.locator('.activity-row').filter({hasText:'곧 종료됩니다.'})).toHaveCount(0)
  await page.evaluate(()=>{
    const capture=window.__capture!,ctx=capture.canvas.getContext('2d')!
    ctx.fillStyle='#111';ctx.fillRect(0,0,capture.canvas.width,capture.canvas.height);capture.track.requestFrame?.()
  })
  await expect(union.getByText('아이콘 감지됨',{exact:true})).toHaveCount(0,{timeout:10000})
  await expect(union.locator('.timer-digits')).toHaveText('--:--')
  await page.getByRole('button',{name:'공유 종료',exact:true}).click()
})

test('recorded Union minute overlay remains identified and reads nine minutes without an expiry alert',async({page})=>{
  test.setTimeout(35000)
  await mockCapture(page)
  await page.addInitScript(({key,settings})=>localStorage.setItem(key,JSON.stringify({version:1,settings})),{key:SETTINGS_KEY,settings:{...DEFAULT_SETTINGS,monitors:DEFAULT_SETTINGS.monitors.map(m=>({...m,enabled:m.kind==='buff'}))}})
  await page.goto('/')
  await beginCapture(page)
  await page.evaluate(async()=>{
    const state=window as unknown as {unionOverlayEnded:boolean;unionOverlayStates:string[]}
    state.unionOverlayEnded=false;state.unionOverlayStates=[]
    const capture=window.__capture!,ctx=capture.canvas.getContext('2d')!,video=document.createElement('video')
    capture.canvas.width=1376;capture.canvas.height=776
    video.src='/tests/fixtures/buff-union-minute-overlay.webm';video.muted=true;await video.play()
    video.onended=()=>{state.unionOverlayEnded=true}
    const draw=()=>{ctx.fillStyle='#151e19';ctx.fillRect(0,0,1376,776);ctx.drawImage(video,688,0);capture.track.requestFrame?.();if(!video.ended)requestAnimationFrame(draw)}
    draw()
  })
  const union=card(page,'유니온의 부')
  await expect(union.getByText('아이콘 감지됨',{exact:true})).toBeVisible({timeout:12000})
  await expect(union.locator('.timer-digits')).toHaveText(/^9:\d{2}$/)
  await page.evaluate(()=>{
    const row=[...document.querySelectorAll('.kind-buff')].find(row=>row.querySelector('.monitor-name')?.textContent==='유니온의 부')!
    const observer=new MutationObserver(()=>{
      const status=row.querySelector('.tiny-status')?.textContent??'',digits=row.querySelector('.timer-digits')?.textContent??''
      // An unreadable transition may show --:--; it must never become seconds
      // or clear a confirmed icon identity while the icon remains visible.
      if(status!=='아이콘 감지됨'||digits!=='--:--'&&!/^9:\d{2}$/.test(digits))(window as unknown as {unionOverlayStates:string[]}).unionOverlayStates.push(`${status}:${digits}`)
    })
    observer.observe(row,{subtree:true,childList:true,characterData:true})
  })
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {unionOverlayEnded:boolean}).unionOverlayEnded),{timeout:14000}).toBe(true)
  expect(await page.evaluate(()=>(window as unknown as {unionOverlayStates:string[]}).unionOverlayStates)).toEqual([])
  await expect(page.locator('.activity-row').filter({hasText:'곧 종료됩니다.'})).toHaveCount(0)
  await expect(union.locator('.timer-digits')).toHaveText(/^9:0\d$/)
  await page.getByRole('button',{name:'공유 종료',exact:true}).click()
})

test('an unreadable Union timer preserves a freshly verified icon and recovers before clearing on removal',async({page})=>{
  test.setTimeout(30000)
  await mockCapture(page)
  await page.addInitScript(({key,settings})=>localStorage.setItem(key,JSON.stringify({version:1,settings})),{key:SETTINGS_KEY,settings:{...DEFAULT_SETTINGS,soundEnabled:false,monitors:[...DEFAULT_SETTINGS.monitors.filter(m=>m.kind!=='buff').map(m=>({...m,enabled:false})),{id:'union-unreadable',name:'유니온의 부',kind:'buff',buffTarget:'union-wealth',enabled:true,roi:{x:.5,y:0,width:.5,height:.5},durationSec:60,warnBeforeSec:10}]}})
  await page.goto('/')
  await beginCapture(page)
  const draw=async(index:number)=>page.evaluate(async index=>{
    const image=new Image();image.src='/tests/fixtures/buff-union-unreadable-time.png';await image.decode()
    const capture=window.__capture!,ctx=capture.canvas.getContext('2d')!
    if(capture.canvas.width!==1376){capture.canvas.width=1376;capture.canvas.height=776}
    ctx.fillStyle='#151e19';ctx.fillRect(0,0,1376,776);ctx.drawImage(image,0,index*200,688,200,688,0,688,200);capture.track.requestFrame?.()
  },index)
  const union=card(page,'유니온의 부')
  await draw(0)
  await expect(union.getByText('아이콘 감지됨',{exact:true})).toBeVisible({timeout:10000})
  await expect(union.locator('.timer-digits')).toHaveText('4:07')
  // Controlled occlusion blanks only clock pixels, leaving the icon intact.
  await draw(1)
  await expect(union.getByText('아이콘 확인 · 시간 판독 대기 · 알림 보류',{exact:true})).toBeVisible()
  await expect(union.getByText('아이콘 감지됨',{exact:true})).toBeVisible()
  await expect(union.locator('.timer-digits')).toHaveText('--:--')
  await draw(2)
  await expect(union.locator('.timer-digits')).toHaveText('4:03',{timeout:6000})
  await expect(union.getByText('아이콘 감지됨',{exact:true})).toBeVisible()
  await expect(page.locator('.activity-row').filter({hasText:'곧 종료됩니다.'})).toHaveCount(0)
  await page.evaluate(()=>{const c=window.__capture!,ctx=c.canvas.getContext('2d')!;ctx.fillStyle='#111';ctx.fillRect(0,0,c.canvas.width,c.canvas.height);c.track.requestFrame?.()})
  await expect(union.getByText('아이콘 감지됨',{exact:true})).toHaveCount(0,{timeout:6000})
  await expect(union.locator('.timer-digits')).toHaveText('--:--')
  await page.getByRole('button',{name:'공유 종료',exact:true}).click()
})

test('recorded sub-minute Union starts tracking and sends one custom forty-second TTS warning',async({page})=>{
  test.setTimeout(35000)
  await mockCapture(page);await mockSpeech(page)
  await page.addInitScript(({key,settings})=>localStorage.setItem(key,JSON.stringify({version:1,settings})),{key:SETTINGS_KEY,settings:{...DEFAULT_SETTINGS,monitors:[...DEFAULT_SETTINGS.monitors.filter(m=>m.kind!=='buff').map(m=>({...m,enabled:false})),{id:'union-seconds-live',name:'유니온의 부',kind:'buff',buffTarget:'union-wealth',enabled:true,roi:{x:.5,y:0,width:.5,height:.5},durationSec:60,warnBeforeSec:40}]}})
  await page.goto('/')
  await beginCapture(page)
  await page.evaluate(async()=>{
    const state=window as unknown as {unionSecondsEnded:boolean;unionSecondsLost:string[]}
    state.unionSecondsEnded=false;state.unionSecondsLost=[]
    const capture=window.__capture!,ctx=capture.canvas.getContext('2d')!,video=document.createElement('video')
    capture.canvas.width=1376;capture.canvas.height=776
    video.src='/tests/fixtures/buff-union-seconds.webm';video.muted=true;await video.play()
    video.onended=()=>{state.unionSecondsEnded=true}
    const draw=()=>{ctx.fillStyle='#151e19';ctx.fillRect(0,0,1376,776);ctx.drawImage(video,688,0);capture.track.requestFrame?.();if(!video.ended)requestAnimationFrame(draw)}
    draw()
  })
  const union=card(page,'유니온의 부'),warning=page.locator('.activity-row').filter({hasText:'유니온의 부 곧 종료됩니다.'})
  await expect(union.getByText('아이콘 감지됨',{exact:true})).toBeVisible({timeout:10000})
  await page.evaluate(()=>{
    const row=document.querySelector('.kind-buff')!
    const observer=new MutationObserver(()=>{const status=row.querySelector('.tiny-status')?.textContent??'';if(['대기 중','인식 실패'].includes(status))(window as unknown as {unionSecondsLost:string[]}).unionSecondsLost.push(status)})
    observer.observe(row,{subtree:true,childList:true,characterData:true})
  })
  await expect(union.locator('.timer-digits')).toHaveText(/^00:/,{timeout:7000})
  await expect(warning).toHaveCount(1,{timeout:12000})
  await expect.poll(()=>page.evaluate(()=>window.__spoken!.filter(u=>u.text==='버프 끝나가요').length)).toBe(1)
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {unionSecondsEnded:boolean}).unionSecondsEnded),{timeout:12000}).toBe(true)
  expect(await page.evaluate(()=>(window as unknown as {unionSecondsLost:string[]}).unionSecondsLost)).toEqual([])
  await expect(warning).toHaveCount(1)
  await page.getByRole('button',{name:'공유 종료',exact:true}).click()
  await expect(union.locator('.timer-digits')).toHaveText('--:--')
})

for(const captureScale of[1,2]){
  test(`actual ten-second Union warning survives reading interruptions at capture scale ${captureScale}`,async({page})=>{
    test.setTimeout(45000)
    await mockCapture(page);await mockSpeech(page)
    await page.addInitScript(({key,settings})=>localStorage.setItem(key,JSON.stringify({version:1,settings})),{key:SETTINGS_KEY,settings:{...DEFAULT_SETTINGS,monitors:[...DEFAULT_SETTINGS.monitors.filter(m=>m.kind!=='buff').map(m=>({...m,enabled:false})),{id:'union-ten-live',name:'유니온의 부',kind:'buff',buffTarget:'union-wealth',enabled:true,roi:{x:.5,y:0,width:.5,height:.5},durationSec:60,warnBeforeSec:10}]}})
    await page.goto('/')
    await beginCapture(page)
    await page.evaluate(async scale=>{
      const capture=window.__capture!,ctx=capture.canvas.getContext('2d')!,video=document.createElement('video')
      capture.canvas.width=1376*scale;capture.canvas.height=776*scale
      ;(window as unknown as {tenVideoEnded:boolean}).tenVideoEnded=false
      video.src='/tests/fixtures/buff-union-ten-second.webm';video.muted=true;await video.play()
      video.onended=()=>{(window as unknown as {tenVideoEnded:boolean}).tenVideoEnded=true}
      const draw=()=>{ctx.fillStyle='#151e19';ctx.fillRect(0,0,capture.canvas.width,capture.canvas.height);ctx.drawImage(video,688*scale,0,688*scale,200*scale);capture.track.requestFrame?.();if(!video.ended)requestAnimationFrame(draw)}
      draw()
    },captureScale)
    const union=card(page,'유니온의 부'),warning=page.locator('.activity-row').filter({hasText:'유니온의 부 곧 종료됩니다.'})
    await expect(union.locator('.timer-digits')).toHaveText(/^\d{1,2}초$/,{timeout:13000})
    await expect(warning).toHaveCount(0)
    await expect(warning).toHaveCount(1,{timeout:17000})
    await expect.poll(()=>page.evaluate(()=>window.__spoken!.filter(u=>u.text==='버프 끝나가요').length)).toBe(1)
    await expect.poll(()=>page.evaluate(()=>(window as unknown as {tenVideoEnded:boolean}).tenVideoEnded),{timeout:12000}).toBe(true)
    await expect(warning).toHaveCount(1)
    expect(await page.evaluate(()=>window.__spoken!.filter(u=>u.text==='버프 끝나가요').length)).toBe(1)
    await page.getByRole('button',{name:'공유 종료',exact:true}).click()
    await expect(union.locator('.timer-digits')).toHaveText('--:--')
  })
}

for(const captureScale of[1,2]){
  test(`actual ten-second potion warning survives small icon capture at capture scale ${captureScale}`,async({page})=>{
    test.setTimeout(45000)
    await mockCapture(page);await mockSpeech(page)
    await page.addInitScript(({key,settings})=>localStorage.setItem(key,JSON.stringify({version:1,settings})),{key:SETTINGS_KEY,settings:{...DEFAULT_SETTINGS,monitors:[...DEFAULT_SETTINGS.monitors.filter(m=>m.kind!=='buff').map(m=>({...m,enabled:false})),{id:'potion-ten-live',name:'비약',kind:'buff',buffTarget:'potion',enabled:true,roi:{x:.5,y:0,width:.5,height:.5},durationSec:60,warnBeforeSec:10},{id:'absent-union-live',name:'유니온의 부',kind:'buff',buffTarget:'union-wealth',enabled:true,roi:{x:.5,y:0,width:.5,height:.5},durationSec:60,warnBeforeSec:10}]}})
    await page.goto('/')
    await beginCapture(page)
    await page.evaluate(async scale=>{
      const capture=window.__capture!,ctx=capture.canvas.getContext('2d')!,video=document.createElement('video')
      capture.canvas.width=1376*scale;capture.canvas.height=776*scale
      ;(window as unknown as {tenVideoEnded:boolean}).tenVideoEnded=false
      const image=new Image();image.src='/tests/fixtures/buff-potion-seconds.png';await image.decode()
      video.src='/tests/fixtures/buff-potion-seconds.webm';video.muted=true;await video.play()
      video.onended=()=>{(window as unknown as {tenVideoEnded:boolean}).tenVideoEnded=true}
      const draw=()=>{ctx.fillStyle='#151e19';ctx.fillRect(0,0,capture.canvas.width,capture.canvas.height);ctx.drawImage(image,0,0,688,388,688*scale,0,688*scale,388*scale);ctx.drawImage(video,1200*scale,100*scale,168*scale,64*scale);capture.track.requestFrame?.();if(!video.ended)requestAnimationFrame(draw)}
      draw()
    },captureScale)
    const union=card(page,'비약'),warning=page.locator('.activity-row').filter({hasText:'비약 곧 종료됩니다.'})
    await expect(union.locator('.timer-digits')).toHaveText(/^\d{1,2}초$/,{timeout:13000})
    await expect(warning).toHaveCount(0)
    await expect(warning).toHaveCount(1,{timeout:22000})
    await expect.poll(()=>page.evaluate(()=>window.__spoken!.filter(u=>u.text==='버프 끝나가요').length)).toBe(1)
    await expect.poll(()=>page.evaluate(()=>(window as unknown as {tenVideoEnded:boolean}).tenVideoEnded),{timeout:12000}).toBe(true)
    await expect(warning).toHaveCount(1)
    await expect(page.locator('.activity-row').filter({hasText:'유니온의 부 곧 종료됩니다.'})).toHaveCount(0)
    expect(await page.evaluate(()=>window.__spoken!.filter(u=>u.text==='버프 끝나가요').length)).toBe(1)
    await page.getByRole('button',{name:'공유 종료',exact:true}).click()
    await expect(union.locator('.timer-digits')).toHaveText('--:--')
  })
}

for(const warnBeforeSec of [10,7,0]){
  test(`recorded Union fade and removal produce one ${warnBeforeSec}-second alert`,async({page})=>{
    test.setTimeout(45000)
    await mockCapture(page)
    if(warnBeforeSec===7)await mockSpeech(page)
    await page.addInitScript(({key,settings})=>localStorage.setItem(key,JSON.stringify({version:1,settings})),{
      key:SETTINGS_KEY,settings:{...DEFAULT_SETTINGS,recordBuffErrors:warnBeforeSec===0,soundEnabled:warnBeforeSec===7,monitors:[
        ...DEFAULT_SETTINGS.monitors.filter(m=>m.kind!=='buff').map(m=>({...m,enabled:false})),
        {id:'union-disappearance',name:'유니온의 부',kind:'buff',buffTarget:'union-wealth',enabled:true,
          roi:{x:.5,y:0,width:.5,height:.5},durationSec:60,warnBeforeSec},
      ]},
    })
    await page.goto('/')
    await beginCapture(page)
    await page.evaluate(async hideLastDigits=>{
      const {canvas,track}=window.__capture!,ctx=canvas.getContext('2d')!
      const video=document.createElement('video')
      video.id='union-disappearance-video'
      video.hidden=true
      document.body.append(video)
      video.src='/tests/fixtures/buff-union-disappearance.webm';video.muted=true
      canvas.width=1376;canvas.height=776
      // Prime the video decoder, then seek to the middle of the brief 17s
      // label. A busy browser may have played past it by the first callback.
      await video.play()
      await new Promise<void>(resolve=>video.requestVideoFrameCallback(()=>resolve()))
      video.pause()
      await new Promise<void>((resolve,reject)=>{
        video.onseeked=()=>resolve()
        video.onerror=()=>reject(new Error('Could not load the Union removal clip'))
        video.currentTime=.2
      })
      function draw(){
        ctx.fillStyle='#151e19';ctx.fillRect(0,0,canvas.width,canvas.height)
        ctx.drawImage(video,932,0)
        // Keep the verified rim and emblem, but hide the timer from 7s on.
        if(hideLastDigits && video.currentTime >= 9.5) ctx.fillRect(932+235,153,23,12)
        track.requestFrame?.()
        if(!video.ended)requestAnimationFrame(draw)
      }
      draw()
    },warnBeforeSec===7)
    const union=card(page,'유니온의 부')
    const video=page.locator('#union-disappearance-video')
    await expect(union).toContainText('최근 시간: 17초',{timeout:13000})
    await video.evaluate(el=>(el as HTMLVideoElement).play())
    const warnings=page.locator('.activity-row').filter({hasText:'유니온의 부 곧 종료됩니다.'})
    const endings=page.locator('.activity-row').filter({hasText:'유니온의 부 종료를 확인했습니다.'})
    if(warnBeforeSec===7){
      await expect.poll(()=>union.textContent(),{timeout:13000,intervals:[200]}).toContain('최근 시간: 8초')
      await expect(warnings).toHaveCount(0)
      await expect(warnings).toHaveCount(1,{timeout:3000})
      const position=await video.evaluate(el=>(el as HTMLVideoElement).currentTime)
      expect(position).toBeGreaterThanOrEqual(9.5)
      expect(position).toBeLessThan(12)
    } else if(warnBeforeSec===10){
      await expect(warnings).toHaveCount(1,{timeout:13000})
    }
    await expect(union).toContainText('아이콘이 사라지는지 확인 중',{timeout:16000})
    await expect(endings).toHaveCount(0)
    await expect(union).toContainText('유니온의 부 종료 확인',{timeout:14000})
    expect(await video.evaluate(el=>(el as HTMLVideoElement).currentTime)).toBeGreaterThanOrEqual(20.2)
    await expect(warnings).toHaveCount(warnBeforeSec>0?1:0)
    await expect(endings).toHaveCount(warnBeforeSec===0?1:0)
    if(warnBeforeSec===0){
      await page.getByRole('button', { name: /기록 \d+건/ }).click()
      const entry = page.locator('.buff-record-list li').filter({ hasText: '종료 알림' })
      await expect(entry).toHaveCount(1)
      await expect(entry).toContainText('아이콘 소멸 전 마지막 관측')
    } else {
      await expect(page.getByRole('button', { name: '기록 0건' })).toBeDisabled()
    }
    await expect.poll(()=>video.evaluate(el=>(el as HTMLVideoElement).ended)).toBe(true)
    await expect(warnings).toHaveCount(warnBeforeSec>0?1:0)
    await expect(endings).toHaveCount(warnBeforeSec===0?1:0)
    if(warnBeforeSec===7){
      expect(await page.evaluate(()=>window.__spoken!.filter(u=>u.text==='버프 끝나가요'))).toHaveLength(1)
    }
  })
}
