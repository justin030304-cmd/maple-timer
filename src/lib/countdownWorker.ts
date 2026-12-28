import { findCountdownBox, readCountdown } from './countdown'

self.onmessage = event => {
  const { frame, cached } = event.data
  try {
    // The capture already contains the requested search area.
    const box = findCountdownBox(frame, { x: 0, y: 0, width: 1, height: 1 }, cached)
    self.postMessage({ box, reading: box ? readCountdown(frame, box) : null })
  } catch {
    self.postMessage({ error: '남은시간 분석 실패 · 자동으로 다시 찾습니다.' })
  }
}
