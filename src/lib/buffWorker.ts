import { matchBuffs } from './buffs'
import type { BuffTarget } from './buffs'
import type { PixelFrame } from './analysis'

interface BuffJob {
  frame: ImageData
  templates?: PixelFrame
  targets: BuffTarget[]
  framedOnly: boolean
}

let templates: PixelFrame | undefined
self.onmessage = ({ data }: MessageEvent<BuffJob>) => {
  try {
    const { frame, targets, framedOnly } = data
    if (data.templates) templates = data.templates
    if (!templates) throw new Error('templates')
    const matches = matchBuffs(frame, templates, targets, framedOnly)
    // Only a hit needs the original frame back for the first digit reading.
    if (matches.length) self.postMessage({ matches, frame }, { transfer: [frame.data.buffer] })
    else self.postMessage({ matches })
  } catch {
    self.postMessage({ error: '버프 아이콘 분석에 실패했습니다.' })
  }
}
