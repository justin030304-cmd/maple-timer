import { BUFF_NAMES } from './buffs'
import { readMonitorAudio } from './monitorAudio'
import type { ModuleKind, Monitor, RuneDetectorSettings, Settings } from '../types'
import { normalizeROI } from './roi'

export const SETTINGS_KEY = 'maple-timer.settings.v1'
export const DEFAULT_SETTINGS: Settings = {
  volume: 1,
  alertBoost: 2,
  soundEnabled: true,
  notificationSound: 'speech',
  voiceURI: '',
  speechRate: 1,
  huntMode: 'exp',
  huntRequiresBuff: false,
  recordBuffErrors: false,
  manaRoi: null,
  expDetectionMode: 'visual',
  expIdleSec: 60,
  runeDetection: { minSize: 5, maxSize: 36, minScore: 0.7 },
  monitors: [
    { id: 'rune', name: '룬', kind: 'rune', enabled: true, roi: null, durationSec: 900, warnBeforeSec: 30 },
    { id: 'exp', name: '경험치 변화', kind: 'exp', enabled: true, roi: null, durationSec: 60, warnBeforeSec: 10 },
    { id: 'countdown', name: '부스터', kind: 'countdown', enabled: true, roi: null, durationSec: 999, warnBeforeSec: 10 },
    { id: 'buff-potion', name: BUFF_NAMES.potion, kind: 'buff', buffTarget: 'potion', enabled: true, roi: null, durationSec: 60, warnBeforeSec: 10 },
    { id: 'buff-union', name: BUFF_NAMES['union-wealth'], kind: 'buff', buffTarget: 'union-wealth', enabled: true, roi: null, durationSec: 60, warnBeforeSec: 10 },
  ],
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>
const cloneDefaults = (): Settings => ({ ...DEFAULT_SETTINGS, runeDetection: { ...DEFAULT_SETTINGS.runeDetection }, monitors: DEFAULT_SETTINGS.monitors.map(monitor => ({ ...monitor })) })
const kinds: ModuleKind[] = ['rune', 'buff', 'exp', 'booster', 'countdown']
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const bounded = (value: unknown, fallback: number, min: number, max: number) => typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback

function readRuneDetection(value: unknown): RuneDetectorSettings {
  const saved = isRecord(value) ? value : {}
  const defaults = DEFAULT_SETTINGS.runeDetection
  const minSize = Math.round(bounded(saved.minSize, defaults.minSize, 3, 64))
  return {
    minSize,
    maxSize: Math.round(bounded(saved.maxSize, Math.max(minSize, defaults.maxSize), minSize, 128)),
    minScore: bounded(saved.minScore, defaults.minScore, 0.4, 0.95),
  }
}

function browserStorage(): StorageLike | null {
  try { return typeof window === 'undefined' ? null : window.localStorage } catch { return null }
}

function readRegion(value: unknown) {
  if (!isRecord(value)) return null
  return normalizeROI({ x: Number(value.x), y: Number(value.y), width: Number(value.width), height: Number(value.height) })
}

function readMonitor(value: unknown): Monitor | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value.id) || typeof value.name !== 'string' || !kinds.includes(value.kind as ModuleKind)) return null
  const durationSec = Math.round(bounded(value.durationSec, 300, 1, 86400))
  // Keep the original EXP crop when switching to the separately saved MP bar.
  const roi = value.kind === 'rune' || value.kind === 'exp' ? readRegion(value.roi) : null
  return {
    id: value.id, name: value.name.trim().slice(0, 60) || '이름 없는 모듈', kind: value.kind as ModuleKind,
    enabled: typeof value.enabled === 'boolean' ? value.enabled : true,
    ...(value.kind === 'buff' && (value.buffTarget === 'potion' || value.buffTarget === 'union-wealth') ? {buffTarget:value.buffTarget} : {}),
    ...(value.audio !== undefined ? { audio: readMonitorAudio(value.audio, value.kind as ModuleKind) } : {}),
    roi, durationSec, warnBeforeSec: Math.round(bounded(value.warnBeforeSec, 30, 0, durationSec)),
  }
}

/** Invalid, old, blocked or corrupt storage always falls back to usable settings. */
export function loadSettings(storage: StorageLike | null = browserStorage()): Settings {
  const defaults = cloneDefaults()
  try {
    const raw: unknown = JSON.parse(storage?.getItem(SETTINGS_KEY) ?? 'null')
    if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.settings)) return defaults
    const saved = raw.settings
    const monitors: Monitor[] = []
    const ids = new Set<string>()
    const hasTarget = (item: Monitor) => monitors.some(m => m.kind === item.kind && m.buffTarget === item.buffTarget)
    for (const value of Array.isArray(saved.monitors) ? saved.monitors.slice(0, 50) : []) {
      const item = readMonitor(value)
      if (!item || ids.has(item.id) || item.kind === 'booster' || (item.kind === 'buff' && !item.buffTarget)) continue
      // Old versions allowed selecting the same target in multiple rows.
      if (hasTarget(item)) continue
      if (item.kind === 'countdown') item.name = '부스터'
      monitors.push(item)
      ids.add(item.id)
    }
    for (const core of defaults.monitors) {
      if (hasTarget(core)) continue
      while (ids.has(core.id)) core.id += '-default'
      monitors.push(core)
      ids.add(core.id)
    }
    return {
      // Apply the louder master level once; preserve explicit zero/mute and
      // every volume the user chooses after this update.
      volume: raw.audioVolumeVersion === 1 || saved.volume === 0 ? bounded(saved.volume, defaults.volume, 0, 1) : 1,
      alertBoost: bounded(saved.alertBoost, defaults.alertBoost, 1, 4),
      soundEnabled: typeof saved.soundEnabled === 'boolean' ? saved.soundEnabled : defaults.soundEnabled,
      notificationSound: saved.notificationSound === 'chime' ? 'chime' : 'speech',
      voiceURI: typeof saved.voiceURI === 'string' ? saved.voiceURI.slice(0, 512) : defaults.voiceURI,
      speechRate: bounded(saved.speechRate, defaults.speechRate, 0.7, 1.3),
      huntMode: saved.huntMode === 'mana' ? 'mana' : 'exp',
      huntRequiresBuff: saved.huntRequiresBuff === true,
      recordBuffErrors: saved.recordBuffErrors === true,
      manaRoi: readRegion(saved.manaRoi),
      expDetectionMode: saved.expDetectionMode === 'ocr' ? 'ocr' : 'visual',
      expIdleSec: Math.round(bounded(saved.expIdleSec, defaults.expIdleSec, 5, 3600)),
      runeDetection: readRuneDetection(saved.runeDetection),
      monitors,
    }
  } catch { return defaults }
}

/** Returns false when browser privacy settings or storage limits prevent persistence. */
export function saveSettings(settings: Settings, storage: StorageLike | null = browserStorage()): boolean {
  try {
    if (!storage) return false
    storage.setItem(SETTINGS_KEY, JSON.stringify({ version: 1, audioVolumeVersion: 1, settings }))
    return true
  } catch { return false }
}
