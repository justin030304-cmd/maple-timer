import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { ROI } from '../types'
import { advanceMana, emptyMana, isManaBarSize, readManaEdge } from '../lib/mana'
import type { ManaState } from '../lib/mana'
import { roiToPixels } from '../lib/roi'
import { captureArea, createFrameCursor } from '../lib/searchFrame'

interface ManaView { stream: MediaStream; roi: ROI; state: ManaState }

export function useManaDetection(stream: MediaStream | null, videoRef: RefObject<HTMLVideoElement | null>, roi: ROI | null, idleSec: number) {
  const limit = useRef(idleSec)
  limit.current = idleSec
  const [view, setView] = useState<ManaView | null>(null)
  useEffect(() => {
    setView(null)
    if (!stream || !roi) return
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    const track = stream.getVideoTracks()[0]
    let state = emptyMana
    let width = 0, height = 0
    const freshFrame = createFrameCursor(stream)
    let displayed = emptyMana
    const publish = () => {
      // Sample at full speed. Publish changed activity, any pending drop,
      // and the first fresh frame across the deadline without delay.
      const before = displayed.lastReadAt ?? 0, after = state.lastReadAt ?? 0
      const deadline = (state.idleSince ?? 0) + limit.current * 1000
      if (state.lastSpentAt === displayed.lastSpentAt && state.idleSince === displayed.idleSince
        && state.error === displayed.error && (state.edge === null) === (displayed.edge === null)
        && !state.pending && !displayed.pending && after >= before && after - before < 1000
        && !(before < deadline && after >= deadline)) return
      displayed = state
      setView({ stream, roi, state })
    }
    const invalidate = (error: string) => {
      if (state.error === error) return
      state = { ...emptyMana, lastSpentAt: state.lastSpentAt, error }
      publish()
    }
    const sample = () => {
      const video = videoRef.current
      if (!context || !video || video.readyState < 2 || !track || track.muted || track.readyState !== 'live') {
        if (state.lastReadAt !== null) invalidate('공유 화면을 읽을 수 없어 MP 알림을 보류합니다.')
        return
      }
      if (video.videoWidth !== width || video.videoHeight !== height) {
        width = video.videoWidth
        height = video.videoHeight
        state = { ...emptyMana, lastSpentAt: state.lastSpentAt }
      }
      const area = roiToPixels(roi, width, height)
      if (!area || !isManaBarSize(area.width, area.height)) {
        invalidate('파란 MP 바 한 줄이 양 끝까지 들어오도록 영역을 좁게 지정해 주세요.')
        return
      }
      try {
        // Repeated reads of a frozen frame cannot confirm a change or an alarm.
        if (!freshFrame(video)) return
        const image = captureArea(context, video, { width, height }, area)
        state = advanceMana(state, readManaEdge(image), Date.now())
        publish()
      } catch {
        invalidate('MP 바를 읽지 못했습니다. 화면 공유와 선택한 영역을 확인해 주세요.')
      }
    }
    sample()
    const timer = window.setInterval(sample, 200)
    return () => clearInterval(timer)
  }, [stream, videoRef, roi])
  // Never present a deadline from a previous stream or selection, even for
  // the render before the effect has cleaned up.
  return view && view.stream === stream && view.roi === roi ? view.state : emptyMana
}
