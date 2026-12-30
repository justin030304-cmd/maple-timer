import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { captureExperienceRegion } from '../lib/experienceVisual'
import type { ROI } from '../types'

/** Automatic and manual searches use the same source coordinates. Only the
 * automatic search backs off when the game window is not visible. */
export function useExperienceRegion(stream: MediaStream | null, videoRef: RefObject<HTMLVideoElement | null>, auto: boolean, onFound: (roi: ROI) => void) {
  const [error, setError] = useState('')
  const context = useRef<CanvasRenderingContext2D | null>(null)
  const find = useCallback(() => {
    const video = videoRef.current
    if (!stream || !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return false
    try {
      context.current ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })
      if (!context.current) throw new Error('canvas')
      const found = captureExperienceRegion(context.current, video)
      if (!found) {
        setError('하단 경험치 바를 찾지 못했습니다. 게임 화면 하단이 보이는지 확인하거나 직접 영역을 지정해 주세요.')
        return false
      }
      onFound(found)
      setError('')
      context.current = null
      return true
    } catch {
      setError('공유 화면을 읽을 수 없습니다. 화면 공유 상태를 확인해 주세요.')
      return false
    }
  }, [stream, videoRef, onFound])

  useEffect(() => {
    setError('')
    if (!stream || !auto) return
    let delay = 500
    const search = () => {
      if (find()) return
      delay = Math.min(3000, delay * 2)
      timer = window.setTimeout(search, delay)
    }
    let timer = window.setTimeout(search, delay)
    return () => window.clearTimeout(timer)
  }, [stream, auto, find])
  useEffect(() => () => { context.current = null }, [stream])
  return { findExperienceRegion: find, experienceRegionError: error }
}
