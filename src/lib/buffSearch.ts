import type { BuffMatch, BuffTarget } from './buffs'
import { captureArea } from './searchFrame'
import type { FrameSize, SearchArea } from './searchFrame'

interface Result { capturedAt: number; matches: BuffMatch[]; frame?: ImageData }
interface Search {
  video: HTMLVideoElement
  size: FrameSize
  area: SearchArea
  framedOnly: boolean
  targets: Set<BuffTarget>
  result: Promise<Result>
  resolve: (result: Result) => void
  reject: (error: Error) => void
}

/** Combine simultaneous requests for the same pixels. Tracking crops never
 * enter this queue, even when the other icon needs a full-screen search. */
export function createBuffSearch(templates: ImageData) {
  const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const queue = new Map<string, Search>()
  let worker: Worker | undefined
  let current: Search | undefined
  let timeout: ReturnType<typeof setTimeout>
  let scheduled: ReturnType<typeof setTimeout>

  const fail = (message: string) => {
    clearTimeout(timeout)
    worker?.terminate()
    worker = undefined
    current?.reject(new Error(message))
    current = undefined
    run()
  }

  function run() {
    if (current || !queue.size) return
    const [key, job] = queue.entries().next().value!
    queue.delete(key)
    current = job
    try {
      if (!context) throw new Error('canvas')
      const capturedAt = Date.now()
      const frame = captureArea(context, job.video, job.size, job.area)
      const first = !worker
      const active = worker ??= new Worker(new URL('./buffWorker.ts', import.meta.url), { type: 'module' })
      active.onmessage = ({ data }) => {
        if (current !== job) return
        if (data.error) { fail(data.error); return }
        clearTimeout(timeout)
        current = undefined
        job.resolve({ capturedAt, matches: data.matches, frame: data.frame })
        run()
      }
      active.onerror = active.onmessageerror = () => {
        if (current === job) fail('버프 분석기가 중단되어 다시 시도합니다.')
      }
      timeout = setTimeout(() => fail('버프 분석 시간이 초과되어 자동으로 다시 찾습니다.'), 15000)
      active.postMessage({ frame, targets: [...job.targets], framedOnly: job.framedOnly, templates: first ? templates : undefined }, [frame.data.buffer])
    } catch {
      fail('버프 화면을 읽을 수 없어 다시 시도합니다.')
    }
  }

  function search(video: HTMLVideoElement, size: FrameSize, area: SearchArea, target: BuffTarget, framedOnly: boolean) {
    const key = [size.width, size.height, area.x, area.y, area.width, area.height, framedOnly].join('/')
    const queued = queue.get(key)
    if (queued) {
      queued.targets.add(target)
      return queued.result
    }
    let resolve!: Search['resolve'], reject!: Search['reject']
    const result = new Promise<Result>((ok, fail) => { resolve = ok; reject = fail })
    queue.set(key, { video, size, area, targets: new Set([target]), framedOnly, result, resolve, reject })
    if (!current && queue.size === 1) scheduled = setTimeout(run, 16)
    return result
  }

  function dispose() {
    clearTimeout(scheduled)
    clearTimeout(timeout)
    worker?.terminate()
    const error = new Error('버프 탐색 종료')
    current?.reject(error)
    current = undefined
    for (const job of queue.values()) job.reject(error)
    queue.clear()
  }
  return { search, dispose }
}
