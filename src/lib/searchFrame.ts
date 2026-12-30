/** Pixel coordinates in the analysis image, before cropping. Only temporary
 * previews are mapped back to normalized video coordinates. */
export interface FrameSize { width: number; height: number }
export interface SearchArea extends FrameSize { x: number; y: number }

export function clipArea(size: FrameSize, left: number, top: number, right: number, bottom: number): SearchArea {
  const x = Math.max(0, Math.floor(left)), y = Math.max(0, Math.floor(top))
  return {
    x, y,
    width: Math.min(size.width, Math.ceil(right)) - x,
    height: Math.min(size.height, Math.ceil(bottom)) - y,
  }
}

export function captureArea(ctx: CanvasRenderingContext2D, source: HTMLVideoElement, size: FrameSize, area: SearchArea) {
  const { x, y, width, height } = area
  if (ctx.canvas.width !== width) ctx.canvas.width = width
  if (ctx.canvas.height !== height) ctx.canvas.height = height
  // Keep the same pixel grid when switching from search to a small tracking crop.
  ctx.drawImage(source, x * source.videoWidth / size.width, y * source.videoHeight / size.height,
    width * source.videoWidth / size.width, height * source.videoHeight / size.height, 0, 0, width, height)
  return ctx.getImageData(0, 0, width, height)
}

/** A polling timer can tick several times while the capture track is frozen.
 * Give each detector its own cursor, independent of the pixels in its ROI. */
export function createFrameCursor(stream: MediaStream) {
  const track = stream.getVideoTracks()[0]
  let lastFrame: number | undefined
  return (video: HTMLVideoElement) => {
    if (!track || track.muted || track.readyState !== 'live') return false
    const frame = video.getVideoPlaybackQuality?.().totalVideoFrames ?? video.currentTime
    if (frame === lastFrame) return false
    lastFrame = frame
    return true
  }
}
