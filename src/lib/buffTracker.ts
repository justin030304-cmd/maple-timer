import { captureArea, clipArea } from './searchFrame'
import type { ROI } from '../types'
import { advanceBuffClock, advanceBuffIdentity, hasWhiteMinuteLabel, recognizeBuffTime, relocateBuff, scoreBuffEdges } from './buffs'
import type { BuffClock, BuffIdentity, BuffMatch, BuffTarget, BuffTimeReading } from './buffs'
import { BUFF_DIGIT_MODEL } from './buffDigitModel'
import type { BuffRecorder } from './buffDiagnostics'
import type { createBuffSearch } from './buffSearch'

export interface BuffObservation {
  clock: BuffClock
  detail: string
  score: number | null
  number: number | null
  candidate: BuffMatch | null
  lastSeenAt?: number
  roi?: ROI
  time?: BuffTimeReading | null
  loading?: boolean
  error?: string
}

export function waitingBuff(clock: BuffClock, detail: string): BuffObservation {
  return { clock, detail, score: null, number: null, candidate: null }
}

export const HUNT_BUFF_GRACE_MS = 3000
export type HuntBuffState = 'active' | 'checking' | 'waiting'

/** A confirmed icon counts even when the label is in minutes. During a brief
 * loss keep the activity baseline but never send an alert on a missing icon. */
export function huntBuffState(observations: Record<string, BuffObservation>, now: number): HuntBuffState {
  let state: HuntBuffState = 'waiting'
  for (const { candidate, lastSeenAt, clock } of Object.values(observations)) {
    if (lastSeenAt === undefined || now < lastSeenAt || now - lastSeenAt >= HUNT_BUFF_GRACE_MS) continue
    if (clock.valid && clock.expiresAt !== null && now >= clock.expiresAt) continue
    if (candidate) return 'active'
    state = 'checking'
  }
  return state
}

interface TrackerOptions {
  video: () => HTMLVideoElement | null
  target: BuffTarget
  warnBeforeSec: number
  templates: ImageData
  search: ReturnType<typeof createBuffSearch>['search']
  previous: BuffClock
  getRecorder: () => BuffRecorder | null
  publish: (observation: BuffObservation, ended?: boolean) => void
}

/** Each icon owns its sampling timer, position and identity. Only the expensive
 * initial / lost-icon search and grouped alert delivery are shared. */
export function startBuffTracker(options: TrackerOptions) {
  const { video, target, templates, search } = options
  const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  let { previous, warnBeforeSec } = options
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let position: BuffMatch | undefined
  let identity: BuffIdentity & { firstRead?: BuffClock } = { candidate: null, frames: 0 }
  let ending: { expiresAt: number; fadedFrames: number } | undefined
  let resolution = ''
  let localMisses = 0, searchMisses = 0
  let lastSeenAt: number | undefined

  function publish(reading: BuffObservation, ended = false) {
    // lastReadAt also advances on misses. Only a confirmed icon renews presence.
    if (!reading.candidate) options.getRecorder()?.miss(target, reading.clock.lastReadAt ?? Date.now())
    if (ended || reading.number === 0) lastSeenAt = undefined
    else if (reading.candidate) lastSeenAt = reading.clock.lastReadAt ?? undefined
    options.publish({ ...reading, lastSeenAt }, ended)
  }

  function schedule(delay: number) {
    timer = setTimeout(() => { timer = undefined; void sample() }, delay)
  }

  function resetSlot() {
    position = undefined
    identity = { candidate: null, frames: 0 }
    ending = undefined
    localMisses = 0
  }

  async function sample() {
    if (disposed) return
    const source = video()
    let now = Date.now()
    let ended = false, retryInitialSearch = false
    const waitingForFrame = !source || source.readyState < 2 || !source.videoWidth || !source.videoHeight
    try {
      if (!source || !context || waitingForFrame) throw new Error('버프 감시 화면을 읽을 수 없습니다.')
      const frameSize = source.videoWidth + 'x' + source.videoHeight
      if (resolution !== frameSize) {
        options.getRecorder()?.reset(target)
        resolution = frameSize
        resetSlot()
        searchMisses = 0
        previous = { ...previous, valid: false, minute: null, beforeJump: undefined, pendingEnd: null, lastNumber: null, lastNumberAt: null, drops: 0 }
      }
      const scale = Math.min(1, 1920 / source.videoWidth)
      const width = Math.round(source.videoWidth * scale), height = Math.round(source.videoHeight * scale)
      const size = { width, height }
      const slot = position
      const wide = !!slot || searchMisses % 4 === 1
      const searchArea = wide ? { x: 0, y: 0, width, height } : clipArea(size, width / 2, 0, width, height / 2)
      let area = searchArea
      let image: ImageData | undefined, found: BuffMatch | undefined
      if (slot) {
        area = clipArea(size, slot.x - slot.size - 4, slot.y - 2 * slot.size - 4, slot.x + 2 * slot.size + 4, slot.y + 3 * slot.size + 4)
        image = captureArea(context, source, size, area)
        const local = { ...slot, x: slot.x - area.x, y: slot.y - area.y }
        // Reuse the current match score instead of reporting the one from the first search.
        local.score = scoreBuffEdges(image, templates, local)
        found = local.score > 0 ? local : relocateBuff(image, templates, local) ?? undefined
      }
      if (!found) {
        const checkingRemoval = (ending?.fadedFrames ?? 0) >= 2
        if (slot && identity.frames >= 2 && localMisses < (checkingRemoval ? 1 : 2)) {
          // Allow for effects covering a fading icon, but recheck before a
          // quick reapplication can hide a genuine disappearance.
          localMisses++
          previous = advanceBuffClock(previous, null, now)
          publish(waitingBuff(previous, '대상 아이콘 재확인 중 · 알림 보류'))
          // A reapplication can close the gap in well under a second. Count
          // time spent checking nearby slots towards the retry interval.
          schedule(checkingRemoval ? Math.max(50, 100 - (Date.now() - now)) : 250)
          return
        }
        // Invalidate a tracked clock before another icon can group it into an alert.
        if (slot || !searchMisses) publish(waitingBuff({ ...previous, valid: false }, '버프 아이콘 자동 탐색 중 · 알림 보류'))
        area = searchArea
        const dense = !wide && searchMisses % 8 === 2
        const result = await search(source, size, area, target, !dense)
        if (disposed) return
        if (resolution !== source.videoWidth + 'x' + source.videoHeight) {
          schedule(0)
          return
        }
        image = result.frame
        now = result.capturedAt
        found = result.matches.find(match => match.target === target)
        retryInitialSearch = !slot && !found && searchMisses === 0
      }
      localMisses = 0
      searchMisses = found ? 0 : searchMisses + 1
      position = found && { ...found, x: found.x + area.x, y: found.y + area.y }
      const priorIdentity = identity
      identity = advanceBuffIdentity(priorIdentity, position ?? null)
      const confirmed = identity.frames >= 2
      let number: number | null = null, time: BuffTimeReading | null = null
      let detail = '대상 아이콘을 찾는 중'
      let whiteMinutes = false
      const rejected: { partial?: BuffTimeReading; minute?: boolean } = {}
      if (found && image) {
        time = recognizeBuffTime(image, found, BUFF_DIGIT_MODEL, rejected)
        if (time) {
          number = time.seconds
          detail = number > 59 ? `아이콘 감지됨 · ${time.display} 남음 · 59초 이하에서 종료 추적` : '초 단위 감소 확인 중'
        } else if (rejected.partial) {
          detail = '분 표시가 가려졌을 수 있어요 · 알림 보류'
        } else if (hasWhiteMinuteLabel(image, found)) {
          whiteMinutes = true
          detail = '분 단위 표시 확인 · 마지막 59초 대기'
        } else detail = '아이콘 확인 · 시간 판독 대기 · 알림 보류'
      }
      // A first reading remains private until the same icon is confirmed.
      let baseline = previous
      if (!confirmed) {
        if (found && number !== null && previous.pendingEnd === null) {
          identity.firstRead = advanceBuffClock(previous, number, now)
        }
        number = null
        time = null
        if (found) detail = '아이콘 후보 연속 확인 중 · 알림 보류'
      } else if (number !== null && priorIdentity.firstRead) baseline = priorIdentity.firstRead

      let clock = advanceBuffClock(baseline, number, now)
      if (target === 'union-wealth') {
        // Union can hide the final digits. Require both a fade and a full
        // search miss before announcing an end without a visible zero.
        if (clock.error || rejected.partial || rejected.minute) ending = undefined
        else if (clock.valid && clock.expiresAt !== null && number !== null && number <= 8) {
          ending = { expiresAt: clock.expiresAt, fadedFrames: 0 }
        } else if (ending && now <= ending.expiresAt + 6000) {
          if (confirmed && number === null && !whiteMinutes) {
            ending.fadedFrames++
            detail = '유니온의 부 아이콘이 사라지는지 확인 중'
            // The icon is still verified but its final digits may fade just
            // before the warning. Bridge at most two seconds from a real read.
            // Never extend this window on blank samples or infer a zero.
            const remaining = ending.expiresAt - now
            if (remaining > 0 && remaining <= warnBeforeSec * 1000 && clock.drops === 2
              && clock.lastNumberAt !== null && now >= clock.lastNumberAt && now - clock.lastNumberAt <= 2000) {
              clock = { ...clock, valid: true }
            }
          } else if (!found) {
            ended = ending.fadedFrames >= 2 && now >= ending.expiresAt - 1000
            if (ended) clock = { ...clock, valid: true, expiresAt: Math.min(now, ending.expiresAt), lastReadAt: Date.now() }
            ending = undefined
          } else if (whiteMinutes || (number !== null && number > 8)) ending = undefined
          else ending.fadedFrames = 0
        } else ending = undefined
      }
      // Retain the raw OCR result even if the clock rejects it below. The
      // coordinates in found are relative to this exact analysis frame.
      if (confirmed && found && image) {
        options.getRecorder()?.observe({
          at: now, source: { width: source.videoWidth, height: source.videoHeight }, analysis: size,
          match: found, frame: image, time: time ?? rejected.partial ?? null, whiteMinutes, rejected: !!clock.error, warnBeforeSec,
        })
      }
      previous = clock
      if (clock.error) { detail = clock.error; number = null; time = null }
      else if (ended) detail = '유니온의 부 종료 확인'
      else if (clock.valid) detail = '종료 시점 추적 중'
      const candidate = confirmed && position ? position : null
      const roi = candidate ? { x: candidate.x / width, y: candidate.y / height, width: candidate.size / width, height: candidate.size / height } : undefined
      publish({ clock, detail, score: found?.score ?? null, number, time, candidate, roi }, ended)
    } catch (error) {
      if (disposed) return
      resetSlot()
      previous = advanceBuffClock(previous, null, now)
      publish({ ...waitingBuff(previous, '분석 실패 · 알림 보류'), error: error instanceof Error ? error.message : '버프 인식 실패' })
    }

    let delay = position ? 800 : 2000
    if (waitingForFrame || retryInitialSearch || identity.frames === 1) delay = 250
    else if (ending?.fadedFrames) {
      // Once removal is plausible, keep the sampling interval close to
      // 200 ms even if reading the faded label itself took a while.
      delay = now >= ending.expiresAt - 1000 ? Math.max(100, 200 - (Date.now() - now)) : 200
    }
    else if (position && previous.pendingEnd !== null && !previous.valid) delay = 400
    // Recheck the live icon at its warning deadline.
    if (previous.valid && previous.expiresAt !== null && warnBeforeSec > 0) {
      const untilWarning = previous.expiresAt - warnBeforeSec * 1000 - Date.now()
      if (untilWarning > 0) delay = Math.min(delay, Math.ceil(untilWarning))
    }
    schedule(delay)
  }

  void sample()
  return {
    setWarning(seconds: number) {
      if (warnBeforeSec === seconds) return
      warnBeforeSec = seconds
      if (timer !== undefined && previous.valid) {
        clearTimeout(timer)
        schedule(0)
      }
    },
    stop() { disposed = true; clearTimeout(timer) },
  }
}
