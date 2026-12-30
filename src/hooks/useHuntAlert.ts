import { useEffect, useRef } from 'react'
import type { Monitor, MonitorRuntime } from '../types'

/** An idle period ends when the player gains EXP or spends MP. Editing the
 * time limit during that period must not create a second notification. */
export function useHuntAlert(stream: MediaStream | null, monitor: Monitor | undefined, runtime: MonitorRuntime | undefined, mana: boolean, idleSec: number, onAlert: (text: string, monitor: Monitor) => void) {
  const alerted = useRef<number | null | undefined>(undefined)
  useEffect(() => {
    alerted.current = undefined
  }, [stream, monitor?.id, monitor?.enabled, mana ? monitor?.roi : null, mana])

  const status = runtime?.status
  const activity = runtime?.lastEventAt
  useEffect(() => {
    // null is a legitimate first MP period, before any observed spend.
    if (!stream || !monitor?.enabled || status !== 'expired' || activity === alerted.current) return
    alerted.current = activity
    const text = mana ? `${idleSec}초 동안 마나 소모가 없었습니다.` : `경험치 숫자가 ${idleSec}초 동안 변하지 않았습니다.`
    onAlert(text, monitor)
  }, [stream, monitor, status, activity, idleSec, mana, onAlert])
}
