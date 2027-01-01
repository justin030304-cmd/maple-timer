import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { Monitor } from '../types'
import { BUFF_ALERT_WINDOW_MS, BUFF_NAMES, clusterBuffAlerts, emptyBuffClock } from '../lib/buffs'
import type { BuffClock, BuffTarget } from '../lib/buffs'
import { createBuffSearch } from '../lib/buffSearch'
import { startBuffTracker, waitingBuff } from '../lib/buffTracker'
import type { BuffRecorder } from '../lib/buffDiagnostics'
import type { BuffObservation } from '../lib/buffTracker'
import templateURL from '../assets/buff-targets.png'

type Target = Monitor & { buffTarget: BuffTarget }
const buffTargets = (monitors: Monitor[], watchForHunt = false) =>
  monitors.filter((m): m is Target => !!m.buffTarget && (m.enabled || watchForHunt))

async function loadTemplates() {
  const img = new Image()
  img.src = templateURL
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = img.width
  canvas.height = img.height
  const context = canvas.getContext('2d')!
  context.drawImage(img, 0, 0)
  return context.getImageData(0, 0, canvas.width, canvas.height)
}

function newSession(source: MediaStream | null) {
  return {
    source,
    clocks: new Map<string, BuffClock>(),
    notified: new Set<string>(),
    history: [] as { expiresAt: number; warnBeforeSec: number }[],
  }
}

function needsDisplay(old: BuffObservation | undefined, next: BuffObservation) {
  if (!old || old.detail !== next.detail || old.error !== next.error || old.number !== next.number
    || old.time?.display !== next.time?.display || old.clock.valid !== next.clock.valid
    || old.clock.expiresAt !== next.clock.expiresAt || old.roi?.x !== next.roi?.x || old.roi?.y !== next.roi?.y
    || old.roi?.width !== next.roi?.width || old.roi?.height !== next.roi?.height) return true
  // Keep freshness visible on stationary icons without publishing every poll.
  return !!next.candidate && (next.clock.lastReadAt ?? 0) - (old.clock.lastReadAt ?? 0) >= 1000
}

interface Options {
  stream: MediaStream | null
  videoRef: RefObject<HTMLVideoElement | null>
  monitors: Monitor[]
  watchForHunt: boolean
  recorder: BuffRecorder | null
  onAlert: (monitors: Monitor[], endedId?: string) => void
}

export function useBuffDetection({ stream, videoRef, monitors, watchForHunt, recorder, onAlert }: Options) {
  const [observations, setObservations] = useState<Record<string, BuffObservation>>({})
  const latest = useRef({ monitors, watchForHunt, recorder, onAlert })
  latest.current = { monitors, watchForHunt, recorder, onAlert }
  const session = useRef<ReturnType<typeof newSession> | null>(null)
  const sync = useRef<(() => void) | null>(null)
  const enabled = buffTargets(monitors, watchForHunt).length > 0

  useEffect(() => {
    setObservations({})
    if (session.current?.source !== stream) session.current = newSession(stream)
    if (!stream || !enabled) return
    const { clocks, history, notified } = session.current
    const displayed = new Map<string, BuffObservation>()
    const trackers = new Map<string, ReturnType<typeof startBuffTracker>>()
    let disposed = false
    let shared: ReturnType<typeof createBuffSearch> | undefined

    function publish(id: string, reading: BuffObservation, ended = false) {
      const { clock } = reading
      const old = clocks.get(id)
      if (old && clock.cycle !== old.cycle) notified.delete(`${id}:${old.cycle}`)
      clocks.set(id, clock)
      if (needsDisplay(displayed.get(id), reading)) {
        displayed.set(id, reading)
        setObservations(current => ({ ...current, [id]: reading }))
      }
      if (!clock.valid) return
      const now = Date.now()
      // Hunting can observe both icons without enabling either expiry alert.
      const targets = buffTargets(latest.current.monitors)
      if (!targets.some(m => m.id === id)) return
      const eligible = targets.flatMap(m => {
        const c = clocks.get(m.id)
        if (!c?.valid || c.expiresAt === null || c.lastReadAt === null || now - c.lastReadAt >= 4000) return []
        if (m.buffTarget === 'union-wealth' && m.warnBeforeSec === 0 && c.lastNumber !== 0 && !(m.id === id && ended)) return []
        return [{ id: m.id, name: BUFF_NAMES[m.buffTarget], expiresAt: c.expiresAt, cycle: c.cycle, warnBeforeSec: m.warnBeforeSec }]
      })
      for (const group of clusterBuffAlerts(eligible, now, notified, BUFF_ALERT_WINDOW_MS, history)) {
        const notifiedTargets = group.map(item => targets.find(m => m.id === item.id)!)
        latest.current.onAlert(notifiedTargets, ended ? id : undefined)
        latest.current.recorder?.alert(now, notifiedTargets.map(m => ({
          target: m.buffTarget, warnBeforeSec: m.warnBeforeSec, ended: ended && m.id === id,
        })))
      }
    }

    const tracked = () => buffTargets(latest.current.monitors, latest.current.watchForHunt)
    const initial = tracked()
    setObservations(Object.fromEntries(initial.map(m => [m.id, { ...waitingBuff(emptyBuffClock(), '버프 인식 모델 준비 중'), loading: true }])))
    void loadTemplates().then(templates => {
      if (disposed) return
      shared = createBuffSearch(templates)
      const { search } = shared
      sync.current = () => {
        const targets = tracked()
        for (const [id, tracker] of trackers) {
          if (targets.some(m => m.id === id)) continue
          tracker.stop()
          trackers.delete(id)
          displayed.delete(id)
        }
        setObservations(current => {
          if (Object.keys(current).every(id => targets.some(m => m.id === id))) return current
          return Object.fromEntries(targets.filter(m => current[m.id]).map(m => [m.id, current[m.id]]))
        })
        for (const m of targets) {
          const tracker = trackers.get(m.id)
          if (tracker) {
            tracker.setWarning(m.warnBeforeSec)
            continue
          }
          const previous = clocks.get(m.id) ?? emptyBuffClock()
          trackers.set(m.id, startBuffTracker({
            target: m.buffTarget, warnBeforeSec: m.warnBeforeSec, templates, search, previous,
            video: () => videoRef.current,
            getRecorder: () => latest.current.recorder,
            publish: (reading, ended) => publish(m.id, reading, ended),
          }))
        }
      }
      sync.current()
    }).catch(error => {
      if (disposed) return
      setObservations(Object.fromEntries(tracked().map(m => [m.id, {
        ...waitingBuff(emptyBuffClock(), '버프 인식 모델을 시작하지 못했습니다'),
        error: error instanceof Error ? error.message : '버프 인식 초기화 실패',
      }])))
    })
    return () => {
      disposed = true
      sync.current = null
      for (const tracker of trackers.values()) tracker.stop()
      shared?.dispose()
    }
  }, [stream, videoRef, enabled])

  // Changing a threshold or toggling one target must not discard the other
  // target's readings, timer or pending search.
  useEffect(() => { sync.current?.() }, [monitors, watchForHunt])
  return session.current?.source === stream ? observations : {}
}
