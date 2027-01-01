import { useCallback, useEffect, useMemo, useState } from 'react'
import { createBuffRecorder } from '../lib/buffDiagnostics'
import { buffRecords } from '../lib/buffRecordStore'
import type { BuffRecord } from '../lib/buffDiagnostics'

export function useBuffRecords(enabled: boolean, stream: MediaStream | null) {
  const [records, setRecords] = useState<BuffRecord[]>([])
  const [storageError, setStorageError] = useState(false)
  const [generation, setGeneration] = useState(0)

  // Storage failures must never interrupt a detector, UI alert or sound.
  const update = useCallback(async (action: 'read' | 'clear' | BuffRecord) => {
    try {
      setRecords(await buffRecords(action))
      setStorageError(false)
    } catch {
      setStorageError(true)
    }
  }, [])

  useEffect(() => {
    const refresh = () => { void update('read') }
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [update])

  // Forget all comparison frames when opting out, clearing or switching sources.
  const recorder = useMemo(() => enabled && stream ? createBuffRecorder(update) : null,
    [enabled, stream, generation, update])
  function clear() {
    setGeneration(n => n + 1)
    void update('clear')
  }

  return { recorder, records, storageError, clear }
}
