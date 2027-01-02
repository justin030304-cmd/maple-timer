import { useEffect, useRef } from 'react'
import type { Monitor, MonitorRuntime } from '../types'

/** Notify once per unchanged EXP value, even if the user edits the idle limit. */
export function useHuntAlert(stream: MediaStream | null, monitor: Monitor | undefined, runtime: MonitorRuntime | undefined, idleSec: number, onAlert: (text: string, monitor: Monitor) => void) {
  const alerted = useRef<number | null>(null)
  useEffect(() => {
    alerted.current = null
  }, [stream, monitor?.id, monitor?.enabled])

  const status = runtime?.status
  const activity = runtime?.lastEventAt
  useEffect(() => {
    if (!stream || !monitor?.enabled || status !== 'expired' || activity == null || activity === alerted.current) return
    alerted.current = activity
    onAlert(`경험치 숫자가 ${idleSec}초 동안 변하지 않았습니다.`, monitor)
  }, [stream, monitor, status, activity, idleSec, onAlert])
}
