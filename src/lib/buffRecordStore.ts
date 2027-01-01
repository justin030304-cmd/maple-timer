import { BUFF_RECORD_LIMIT } from './buffDiagnostics'
import type { BuffRecord } from './buffDiagnostics'
import { BUFF_NAMES } from './buffs'

const STORE = 'records'
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('maple-timer.buff-diagnostics', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { autoIncrement: true })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

// Writes, trimming and the refreshed view share one transaction, including
// when both detectors report in the same tick. Images never enter settings.
export async function buffRecords(action: 'read' | 'clear' | BuffRecord): Promise<BuffRecord[]> {
  const db = await openDatabase()
  try {
    return await new Promise<BuffRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE, action === 'read' ? 'readonly' : 'readwrite')
      const store = tx.objectStore(STORE)
      tx.onabort = () => reject(tx.error)
      if (action === 'clear') store.clear()
      if (typeof action === 'object') store.add(action)
      const rows = store.getAll()
      if (typeof action === 'object') {
        const keys = store.getAllKeys()
        keys.onsuccess = () => {
          for (const key of keys.result.slice(0, -BUFF_RECORD_LIMIT)) store.delete(key)
        }
      }
      tx.oncomplete = () => resolve(rows.result.slice(-BUFF_RECORD_LIMIT).reverse())
    })
  } finally {
    db.close()
  }
}

// Encode only for a download. Both the preview and JSON use the exact detector pixels.
function buffRecordExport(records: BuffRecord[]) {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')
  const withPng = (sample: BuffRecord['buffs'][number]['current']) => {
    if (!sample) return null
    const { pixels, ...metadata } = sample
    canvas.width = canvas.height = sample.iconSize
    ctx.putImageData(new ImageData(pixels, sample.iconSize, sample.iconSize), 0, 0)
    return { ...metadata, iconPng: canvas.toDataURL('image/png') }
  }
  return records.map(record => ({
    ...record, recordedAt: new Date(record.at).toISOString(),
    buffs: record.buffs.map(({ previous, current, ...info }) => ({
      ...info, name: BUFF_NAMES[info.target], previous: withPng(previous), current: withPng(current),
    })),
  }))
}

export function downloadBuffRecords(records: BuffRecord[]) {
  const file = { version: 1, exportedAt: new Date().toISOString(), records: buffRecordExport(records) }
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'maple-buffs-' + file.exportedAt.replace(/[:.]/g, '-') + '.json'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
}
