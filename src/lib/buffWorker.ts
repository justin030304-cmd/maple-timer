import { matchBuffs } from './buffs'
import type { BuffTarget } from './buffs'
import type { PixelFrame } from './analysis'

interface BuffJob {
  id: number
  frame: PixelFrame
  templates: PixelFrame
  targets: BuffTarget[]
  framedOnly: boolean
}

self.onmessage = ({ data: { id, frame, templates, targets, framedOnly } }: MessageEvent<BuffJob>) => {
  try {
    self.postMessage({ id, matches: matchBuffs(frame, templates, targets, framedOnly) })
  } catch {
    self.postMessage({ id, error: '버프 아이콘 분석에 실패했습니다.' })
  }
}
