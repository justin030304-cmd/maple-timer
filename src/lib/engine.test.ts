import { describe, expect, it } from 'vitest'
import { measureFrameChange } from './analysis'
import { createRuntime, formatTime, timerRuntime } from './engine'
import { normalizeROI, roiFromPoints, roiToPixels } from './roi'
import { DEFAULT_SETTINGS, loadSettings, saveSettings, SETTINGS_KEY } from './settings'
import type { Monitor } from '../types'
import type { ExpObservation, TimerOptions } from './engine'
import { huntBuffState, waitingBuff } from './buffTracker'
import { emptyBuffClock } from './buffs'
import type { BuffTarget } from './buffs'

const monitor: Monitor = { id: 'test', name: '테스트', kind: 'buff', enabled: true, roi: { x: 0.125, y: 0.125, width: 0.25, height: 0.25 }, durationSec: 120, warnBeforeSec: 10 }
const options: TimerOptions = { expIdleSec: 30, hasSource: true }
const expMonitor: Monitor = { ...monitor, kind: 'exp' }
const observation = (patch: Partial<ExpObservation> = {}): ExpObservation => ({ value: '123456', lastChangedAt: 1000, lastReadAt: 1000, valid: true, ...patch })
const expOptions = (now: number, patch: Partial<ExpObservation> = {}): TimerOptions => ({ ...options, exp: observation({ lastReadAt: now, ...patch }) })

describe('buff condition for hunting inactivity', () => {
  const icon = (target: BuffTarget) => ({
    ...waitingBuff(emptyBuffClock(), '분 단위 표시 확인'), lastSeenAt: 1000,
    candidate: { target, x: 30, y: 12, size: 32, score: .95 },
  })
  const potion = icon('potion'), union = icon('union-wealth')
  const lost = { ...potion, candidate: null }

  it('accepts either confirmed minute icon without requiring a countdown', () => {
    expect(huntBuffState({}, 1000)).toBe('waiting')
    expect(huntBuffState({ potion: waitingBuff(emptyBuffClock(), '후보') }, 1000)).toBe('waiting')
    expect(huntBuffState({ potion }, 1000)).toBe('active')
    expect(huntBuffState({ lost, union }, 1200)).toBe('active')
    expect(huntBuffState({ potion, union: lost }, 1200)).toBe('active')
  })
  it('holds briefly on a miss and ignores stale or expired icons', () => {
    expect(huntBuffState({ lost }, 3999)).toBe('checking')
    expect(huntBuffState({ lost }, 4000)).toBe('waiting')
    expect(huntBuffState({ potion }, 4000)).toBe('waiting')
    const ended = { ...union, clock: { ...union.clock, valid: true, expiresAt: 1500 } }
    expect(huntBuffState({ ended }, 1500)).toBe('waiting')
    expect(huntBuffState({ ended, potion }, 1500)).toBe('active')
  })
  it.each(['waiting', 'checking'] as const)('blocks both expired sources while %s', huntBuff => {
    const mana = { edge: 80, pending: null, idleSince: 1000, lastSpentAt: null, lastReadAt: 31000 }
    for (const source of [expOptions(31000), { ...options, mana }]) {
      expect(timerRuntime(expMonitor, null, 31000, { ...source, huntBuff })).toMatchObject({ status: 'waiting', lastEventAt: null })
      expect(timerRuntime(expMonitor, null, 31000, { ...source, huntBuff: 'active' }).status).toBe('expired')
    }
  })
})

describe('experience number OCR inactivity', () => {
  it('counts confirmed numeric value changes without accumulating interval drift', () => {
    expect(timerRuntime(expMonitor, 999999, 12500, expOptions(12500))).toMatchObject({ status: 'running', remainingSec: 18.5, lastEventAt: 1000 })
  })
  it('alerts only after the inactivity threshold while identical values keep being read', () => {
    expect(timerRuntime(expMonitor, null, 29000, expOptions(29000)).status).toBe('running')
    expect(timerRuntime(expMonitor, null, 31000, expOptions(31000))).toMatchObject({ status: 'expired', remainingSec: 0, lastEventAt: 1000 })
    expect(timerRuntime(expMonitor, null, 1000000, expOptions(1000000))).toMatchObject({ status: 'expired', remainingSec: 0, lastEventAt: 1000 })
  })
  it('never lets disabled modules alert', () => {
    expect(timerRuntime({ ...expMonitor, enabled: false }, 1000, 999999, expOptions(999999)).status).toBe('disabled')
  })
  it('resets only when the confirmed numeric value changes, not on each fresh read', () => {
    expect(timerRuntime(expMonitor, 32000, 32000, expOptions(32000))).toMatchObject({ status: 'expired', remainingSec: 0, lastEventAt: 1000 })
    expect(timerRuntime(expMonitor, 1000, 32000, expOptions(32000, { value: '123457', lastChangedAt: 32000 }))).toMatchObject({ status: 'running', remainingSec: 30, lastEventAt: 32000 })
    expect(timerRuntime(expMonitor, 32000, 12000, { ...expOptions(12000), expIdleSec: 10 }).status).toBe('expired')
  })
  it('requires a shared source and a region before any timer can run', () => {
    expect(timerRuntime(expMonitor, 1000, 999999, { ...expOptions(999999), hasSource: false }).status).toBe('waiting')
    expect(timerRuntime({ ...expMonitor, roi: null }, 1000, 999999, expOptions(999999)).status).toBe('unconfigured')
    expect(createRuntime(monitor).status).toBe('waiting')
  })
  it('does not treat remembered timestamps as real buff or booster detections', () => {
    for (const kind of ['buff', 'booster'] as const) {
      expect(timerRuntime({ ...monitor, kind }, 1000, 999999, options).status).toBe('no-sample')
    }
  })
  it('waits for a model or first numeric reading and ignores remembered pixel timestamps', () => {
    expect(timerRuntime(expMonitor, 1000, 999999, options)).toMatchObject({ status: 'waiting', lastEventAt: null })
    expect(timerRuntime(expMonitor, 1000, 999999, expOptions(999999, { loading: true }))).toMatchObject({ status: 'waiting', detail: '경험치 숫자 인식 모델 준비 중' })
  })
  it('blocks alerts for invalid, empty, errored, or unconfirmed OCR values', () => {
    for (const patch of [{ valid: false }, { value: null }, { value: '' }, { value: '   ' }, { error: 'OCR 엔진 오류' }] as Partial<ExpObservation>[]) {
      expect(timerRuntime(expMonitor, 1000, 999999, expOptions(999999, patch)).status).toBe('error')
    }
    expect(timerRuntime(expMonitor, 1000, 999999, expOptions(999999, { lastChangedAt: null })).status).toBe('waiting')
  })
  it('waits for matching numeric readings without labeling confirmation as a model load or error', () => {
    expect(timerRuntime(expMonitor, null, 999999, expOptions(999999, { valid: false, confirming: true }))).toMatchObject({ status: 'waiting', detail: '경험치 숫자 연속 확인 중', lastEventAt: 1000 })
    expect(timerRuntime(expMonitor, null, 999999, expOptions(999999, { valid: false, confirming: true, error: 'OCR 엔진 오류' }))).toMatchObject({ status: 'error', detail: 'OCR 엔진 오류' })
  })
  it('rejects stale or missing readings instead of interpreting OCR failure as inactivity', () => {
    expect(timerRuntime(expMonitor, null, 40000, expOptions(35999)).status).toBe('error')
    expect(timerRuntime(expMonitor, null, 40000, expOptions(36000)).status).toBe('expired')
    expect(timerRuntime(expMonitor, null, 40000, expOptions(40000, { lastReadAt: null })).status).toBe('error')
    expect(timerRuntime(expMonitor, null, 40000, expOptions(40000, { lastReadAt: Number.NaN })).status).toBe('error')
  })
  it('requires a fresh EXP sample across the deadline even before the stale timeout', () => {
    expect(timerRuntime(expMonitor, null, 32000, expOptions(30999)).status).toBe('running')
    expect(timerRuntime(expMonitor, null, 32000, expOptions(31000)).status).toBe('expired')
  })
  it('keeps established visual monitoring active during a change check without allowing expiry', () => {
    expect(timerRuntime(expMonitor, null, 40000, expOptions(40000, { changePending: true }))).toMatchObject({ status: 'running', remainingSec: 30, lastEventAt: 1000 })
    expect(timerRuntime(expMonitor, null, 40000, expOptions(35999, { changePending: true })).status).toBe('error')
    // A rejected change resumes the old deadline; it must not reset inactivity.
    expect(timerRuntime(expMonitor, null, 40000, expOptions(40000, { changePending: false })).status).toBe('expired')
  })
  it('surfaces OCR engine errors and suppresses alerts after sharing ends', () => {
    expect(timerRuntime(expMonitor, 1000, 999999, expOptions(999999, { error: '숫자 읽기 실패' }))).toMatchObject({ status: 'error', detail: '숫자 읽기 실패' })
    expect(timerRuntime(expMonitor, 1000, 999999, { ...expOptions(999999, { error: '숫자 읽기 실패' }), hasSource: false }).status).toBe('waiting')
  })
  it('formats negative and nonfinite times safely', () => {
    expect(formatTime(60.2)).toBe('01:01')
    expect(formatTime(-1)).toBe('00:00')
    expect(formatTime(Number.NaN)).toBe('00:00')
  })
})

describe('live rune icon observations', () => {
  const rune: Monitor = { ...monitor, kind: 'rune' }

  it('waits for a first frame rather than inventing a detection or countdown', () => {
    expect(timerRuntime(rune, 1000, 999999, options)).toMatchObject({ status: 'waiting', remainingSec: 0 })
  })
  it('watches real frames when no rune candidate is present', () => {
    expect(timerRuntime(rune, null, 5000, { ...options, rune: { present: false, score: 0.2 } })).toMatchObject({ status: 'watching', remainingSec: 0 })
  })
  it('reports an observed candidate without implying activation or a cooldown', () => {
    const runtime = timerRuntime(rune, 5000, 500000, { ...options, rune: { present: true, score: 0.86 } })
    expect(runtime).toMatchObject({ status: 'detected', remainingSec: 0, lastEventAt: 5000 })
    expect(runtime.detail).toContain('색상·모양 기반 실험')
  })
  it('stops observations when disabled, sharing ends, or its region is removed', () => {
    const detected = { ...options, rune: { present: true, score: 0.9 } }
    expect(timerRuntime({ ...rune, enabled: false }, 5000, 5000, detected).status).toBe('disabled')
    expect(timerRuntime(rune, 5000, 5000, { ...detected, hasSource: false }).status).toBe('waiting')
    expect(timerRuntime({ ...rune, roi: null }, 5000, 5000, detected).status).toBe('unconfigured')
  })
  it('surfaces analysis failures instead of keeping a stale detected status', () => {
    expect(timerRuntime(rune, 5000, 5000, { ...options, rune: { present: true, score: null, frameError: '미니맵 프레임 읽기 실패' } })).toMatchObject({ status: 'error', detail: '미니맵 프레임 읽기 실패' })
  })
})

describe('ROI coordinates', () => {
  it('supports dragging in either direction', () => {
    const roi = roiFromPoints({ x: 0.8, y: 0.9 }, { x: 0.2, y: 0.3 })!
    expect(roi.x).toBeCloseTo(0.2)
    expect(roi.width).toBeCloseTo(0.6)
    expect(roi.height).toBeCloseTo(0.6)
  })
  it('clips selections to the source image', () => {
    expect(normalizeROI({ x: -1, y: -1, width: 3, height: 3 })).toEqual({ x: 0, y: 0, width: 1, height: 1 })
  })
  it('rejects clicks, tiny selections, and invalid numbers', () => {
    expect(roiFromPoints({ x: 0.2, y: 0.2 }, { x: 0.2, y: 0.2 })).toBeNull()
    expect(normalizeROI({ x: NaN, y: 0, width: 1, height: 1 })).toBeNull()
  })
  it('maps normalized regions into source pixels, not preview pixels', () => {
    expect(roiToPixels({ x: 0.25, y: 0.5, width: 0.5, height: 0.25 }, 1920, 1080)).toEqual({ x: 480, y: 540, width: 960, height: 270 })
  })
})

function memoryStorage(initial = '') {
  let value = initial
  return { getItem: (_key: string) => value, setItem: (_key: string, next: string) => { value = next } }
}

describe('persistent settings', () => {
  it('opts in to buff-only hunting explicitly and persists it across modes', () => {
    for (const huntRequiresBuff of [undefined, false, 'true', 1]) {
      const storage = memoryStorage(JSON.stringify({ version: 1, settings: { huntRequiresBuff } }))
      expect(loadSettings(storage).huntRequiresBuff).toBe(false)
    }
    const storage = memoryStorage()
    saveSettings({ ...DEFAULT_SETTINGS, huntRequiresBuff: true, huntMode: 'mana' }, storage)
    expect(loadSettings(storage).huntRequiresBuff).toBe(true)
    saveSettings({ ...loadSettings(storage), huntMode: 'exp' }, storage)
    expect(loadSettings(storage).huntRequiresBuff).toBe(true)
  })
  it('fills missing automatic targets and clears only obsolete coordinates', () => {
    const previous = { volume: 0.2, soundEnabled: false, expIdleSec: 45, monitors: [{ ...monitor, id: 'custom-buff', buffTarget: 'potion' as const }, ...DEFAULT_SETTINGS.monitors.filter(item => item.kind !== 'buff')] }
    const storage = memoryStorage(JSON.stringify({ version: 1, settings: previous }))
    const loaded = loadSettings(storage)
    expect(loaded).toMatchObject({ soundEnabled: false, expIdleSec: 45, volume: 1, voiceURI: '', speechRate: 1, notificationSound: 'speech', runeDetection: { minSize: 5, maxSize: 36, minScore: 0.7 } })
    expect(loaded.monitors[0]).toEqual({ ...previous.monitors[0], roi: null })
    expect(loaded.monitors.filter(m => m.kind === 'buff').map(m => m.buffTarget)).toEqual(['potion','union-wealth'])
    expect(loaded.monitors.at(-1)).toMatchObject({ enabled:true, roi:null, warnBeforeSec:10 })
  })
  it('preserves the selected speech voice and bounds invalid speech preferences', () => {
    const storage = memoryStorage(JSON.stringify({ version: 1, settings: { voiceURI: 'Microsoft SunHi Korean', speechRate: 9, notificationSound: 'invalid', monitors: DEFAULT_SETTINGS.monitors } }))
    const loaded = loadSettings(storage)
    expect(loaded).toMatchObject({ voiceURI: 'Microsoft SunHi Korean', speechRate: 1.3, notificationSound: 'speech' })
  })
  it('keeps the MP choice separate from EXP and defaults older settings to experience', () => {
    const prior = { expDetectionMode: 'ocr', monitors: [expMonitor], expIdleSec: 35 }
    const storage = memoryStorage(JSON.stringify({ version: 1, settings: prior }))
    const settings = loadSettings(storage)
    expect(settings).toMatchObject({ huntMode: 'exp', manaRoi: null, expDetectionMode: 'ocr' })
    const manaRoi = { x: .5, y: .75, width: .125, height: .03125 }
    saveSettings({ ...settings, huntMode: 'mana', manaRoi }, storage)
    const reloaded = loadSettings(storage)
    expect(reloaded).toMatchObject({ huntMode: 'mana', manaRoi, expIdleSec: 35, expDetectionMode: 'ocr' })
    expect(reloaded.monitors.find(m => m.kind === 'exp')?.roi).toEqual(expMonitor.roi)
    expect(loadSettings(memoryStorage(JSON.stringify({ version: 1, settings: {
      huntMode: 'both', manaRoi: { ...manaRoi, width: 0 },
    } })))).toMatchObject({ huntMode: 'exp', manaRoi: null })
  })
  it('roundtrips customized rune detector thresholds', () => {
    const storage = memoryStorage()
    const settings = { ...DEFAULT_SETTINGS, runeDetection: { minSize: 9, maxSize: 48, minScore: 0.82 } }
    expect(saveSettings(settings, storage)).toBe(true)
    expect(loadSettings(storage).runeDetection).toEqual(settings.runeDetection)
  })
  it('bounds rune sizes and scores and preserves minimum-to-maximum ordering', () => {
    const read = (runeDetection: unknown) => loadSettings(memoryStorage(JSON.stringify({ version: 1, settings: { runeDetection } }))).runeDetection
    expect(read({ minSize: 999, maxSize: 1, minScore: 2 })).toEqual({ minSize: 64, maxSize: 64, minScore: 0.95 })
    expect(read({ minSize: -1, maxSize: 999, minScore: -1 })).toEqual({ minSize: 3, maxSize: 128, minScore: 0.4 })
    expect(read({ minSize: 64 })).toEqual({ minSize: 64, maxSize: 64, minScore: 0.7 })
    expect(read('invalid')).toEqual(DEFAULT_SETTINGS.runeDetection)
  })
  it('roundtrips settings and custom buffs', () => {
    const storage = memoryStorage()
    const settings = { ...DEFAULT_SETTINGS, volume: 0.3, monitors: DEFAULT_SETTINGS.monitors.map(m => m.buffTarget === 'potion' ? { ...m, id: 'custom-buff', name: '테스트', enabled: false, warnBeforeSec: 22 } : m) }
    expect(saveSettings(settings, storage)).toBe(true)
    expect(loadSettings(storage)).toEqual(settings)
  })
  it('removes retired rows while preserving the renamed booster and tracked buffs', () => {
    const booster:Monitor={id:'old-countdown',name:'남은시간',kind:'countdown',enabled:false,roi:{x:.25,y:.125,width:.5,height:.25},durationSec:999,warnBeforeSec:17,audio:{sound:'dingdong',volume:.35,voiceURI:'saved',speechText:'사용자 문구'}}
    const potion:Monitor={...monitor,id:'potion',name:'비약',buffTarget:'potion'}
    const union:Monitor={...monitor,id:'union',name:'유니온의 부',buffTarget:'union-wealth'}
    const storage=memoryStorage(JSON.stringify({version:1,settings:{...DEFAULT_SETTINGS,monitors:[booster,potion,union,{...monitor,id:'legacy-booster',kind:'booster'},{...monitor,id:'manual-buff'}]}}))
    const loaded=loadSettings(storage)
    expect(loaded.monitors.find(m=>m.id===booster.id)).toEqual({...booster,name:'부스터',roi:null})
    expect(loaded.monitors.find(m=>m.id===potion.id)).toEqual({...potion,roi:null})
    expect(loaded.monitors.find(m=>m.id===union.id)).toEqual({...union,roi:null})
    expect(loaded.monitors.some(m=>m.kind==='booster'||(m.kind==='buff'&&!m.buffTarget))).toBe(false)
    saveSettings(loaded,storage)
    expect(loadSettings(storage)).toEqual(loaded)
  })
  it('raises the old master volume once and preserves later adjustments', () => {
    const storage=memoryStorage(JSON.stringify({version:1,settings:{...DEFAULT_SETTINGS,volume:.35}}))
    const louder=loadSettings(storage)
    expect(louder.volume).toBe(1)
    saveSettings({...louder,volume:.24},storage)
    expect(loadSettings(storage).volume).toBe(.24)
  })
  it('preserves explicit silence and individual monitor levels when increasing volume', () => {
    const individual={...DEFAULT_SETTINGS.monitors[0],audio:{sound:'speech' as const,volume:.35,voiceURI:'saved',speechText:'사용자 문구'}}
    const load=(volume:number)=>loadSettings(memoryStorage(JSON.stringify({version:1,settings:{...DEFAULT_SETTINGS,volume,soundEnabled:false,monitors:[individual,...DEFAULT_SETTINGS.monitors.slice(1)]}})))
    expect(load(0).volume).toBe(0)
    const louder=load(.5)
    expect(louder.soundEnabled).toBe(false)
    expect(louder.monitors[0].audio).toEqual(individual.audio)
  })
  it('drops obsolete speech cues while preserving volume, mute and standalone bell settings', () => {
    const storage = memoryStorage(JSON.stringify({
      version: 1, audioVolumeVersion: 1,
      settings: { volume: .6, alertBoost: 99, speechLeadIn: true, speechLeadInVolume: 1, soundEnabled: false },
    }))
    const settings = loadSettings(storage)
    expect(settings).toMatchObject({ volume: .6, alertBoost: 4, soundEnabled: false })
    expect(settings).not.toHaveProperty('speechLeadIn')
    expect(settings).not.toHaveProperty('speechLeadInVolume')
    saveSettings({ ...settings, alertBoost: 1.5 }, storage)
    expect(loadSettings(storage)).toMatchObject({ alertBoost: 1.5, volume: .6, soundEnabled: false })
  })
  it('recovers from corrupted and version-mismatched storage', () => {
    expect(loadSettings(memoryStorage('{'))).toEqual(DEFAULT_SETTINGS)
    expect(loadSettings(memoryStorage(JSON.stringify({ version: 2, settings: {} })))).toEqual(DEFAULT_SETTINGS)
  })
  it('survives unavailable localStorage', () => {
    const storage = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('full') } }
    expect(loadSettings(storage)).toEqual(DEFAULT_SETTINGS)
    expect(saveSettings(DEFAULT_SETTINGS, storage)).toBe(false)
    expect(saveSettings(DEFAULT_SETTINGS, null)).toBe(false)
  })
  it('clamps out-of-range numbers and keeps core modules available', () => {
    const storage = memoryStorage(JSON.stringify({ version: 1, settings: { volume: 10, expIdleSec: -1, monitors: [] } }))
    const loaded = loadSettings(storage)
    expect(loaded.volume).toBe(1)
    expect(loaded.expIdleSec).toBe(5)
    expect(loaded.monitors.map(item => item.kind)).toEqual(['rune', 'exp', 'countdown', 'buff', 'buff'])
  })
  it('keeps existing toggles and names without duplicating a target or ID', () => {
    const potion={...monitor,id:'buff-union',buffTarget:'potion',enabled:false,name:'내 비약'}
    const exp={...monitor,id:'exp',kind:'exp'}
    const loaded=loadSettings(memoryStorage(JSON.stringify({version:1,settings:{monitors:[potion,{...potion,id:'other'},exp]}})))
    expect(loaded.monitors.filter(m=>m.buffTarget==='potion')).toEqual([{...potion,roi:null}])
    expect(loaded.monitors.find(m=>m.kind==='exp')).toEqual(exp)
    expect(loaded.monitors.filter(m=>m.buffTarget==='union-wealth')).toHaveLength(1)
    expect(new Set(loaded.monitors.map(m=>m.id)).size).toBe(5)
  })
  it('rejects malformed monitors and duplicate IDs', () => {
    const storage = memoryStorage(JSON.stringify({ version: 1, settings: { monitors: [null, { id: 'broken' }, {...monitor,buffTarget:'potion'}, {...monitor,buffTarget:'potion'}] } }))
    expect(loadSettings(storage).monitors.filter(item => item.id === 'test')).toHaveLength(1)
  })
  it('uses independent defaults between loads', () => {
    const loaded = loadSettings(null)
    loaded.monitors[0].enabled = false
    loaded.runeDetection.minSize = 60
    expect(loadSettings(null).monitors[0].enabled).toBe(true)
    expect(loadSettings(null).runeDetection.minSize).toBe(5)
    expect(SETTINGS_KEY).toContain('.v1')
  })
})

describe('local pixel-change measurement', () => {
  const frame = (value: number) => ({ width: 1, height: 1, data: new Uint8ClampedArray([value, value, value, 255]) })
  it('does not invent a change without a matching baseline', () => {
    expect(measureFrameChange(null, frame(0))).toBeNull()
    expect(measureFrameChange({ width: 2, height: 1, data: new Uint8ClampedArray(8) }, frame(0))).toBeNull()
  })
  it('measures identical and maximally different frames', () => {
    expect(measureFrameChange(frame(20), frame(20))).toBe(0)
    expect(measureFrameChange(frame(0), frame(255))).toBe(1)
  })
  it('rejects malformed frame buffers', () => {
    expect(() => measureFrameChange(null, { width: 2, height: 2, data: new Uint8ClampedArray(1) })).toThrow()
  })
})
