import type { PixelFrame } from './analysis'
import type { ROI } from '../types'
import { COUNTDOWN_DIGITS, COUNTDOWN_HEADER } from './countdownModel'

export interface CountdownBox { x:number; y:number; scale:number }
export interface CountdownReading { seconds:number; wholeSeconds:boolean; box:CountdownBox; roi:ROI; score:number }
const white=(f:PixelFrame,x:number,y:number)=>{
  x=Math.round(x);y=Math.round(y)
  if(x<0||y<0||x>=f.width||y>=f.height)return false
  const i=(y*f.width+x)*4
  return Math.min(f.data[i],f.data[i+1],f.data[i+2])>145
}
const points:{x:number;y:number;on:boolean}[]=[]
for(let y=1;y<17;y+=2)for(let x=1;x<67;x+=2)points.push({x,y,on:COUNTDOWN_HEADER[y*68+x]==='1'})
const positive=points.filter(p=>p.on),negative=points.filter(p=>!p.on)
function headerScore(frame:PixelFrame,box:CountdownBox,coarse=false){
  const stride=coarse?5:1
  let yes=0,no=0,ny=0,nn=0
  for(let i=0;i<positive.length;i+=stride){const p=positive[i];ny++;if(white(frame,box.x+p.x*box.scale,box.y+p.y*box.scale))yes++}
  for(let i=0;i<negative.length;i+=stride){const p=negative[i];nn++;if(!white(frame,box.x+p.x*box.scale,box.y+p.y*box.scale))no++}
  return (yes/ny+no/nn)/2
}

/** Finds the static clock/남은시간 label, rather than treating arbitrary digits as a timer. */
export function findCountdownBox(frame:PixelFrame,roi:ROI|null=null,cached?:CountdownBox|null):CountdownBox|null{
  if(cached&&headerScore(frame,cached)>(cached.scale<1?.8:.88))return cached
  const region=roi??{x:.25,y:0,width:.5,height:.32}
  const left=Math.max(0,Math.floor(region.x*frame.width)),top=Math.max(0,Math.floor(region.y*frame.height))
  const right=Math.min(frame.width,(region.x+region.width)*frame.width),bottom=Math.min(frame.height,(region.y+region.height)*frame.height)
  const candidates:{box:CountdownBox;score:number}[]=[]
  for(const scale of [1,1.25,.8,1.5,.65,2,.5]){
    const step=Math.max(1,Math.floor(scale))
    for(let y=top;y<bottom-18*scale;y+=step)for(let x=left;x<right-68*scale;x+=step){
      const box={x,y,scale}
      if(headerScore(frame,box,true)<.79)continue
      const score=headerScore(frame,box)
      if(score<.8)continue
      if(score>(scale<1?.82:.94)&&readCountdown(frame,box))return box
      if(candidates.length<8||score>candidates[candidates.length-1].score){candidates.push({box,score});candidates.sort((a,b)=>b.score-a.score);candidates.length=Math.min(8,candidates.length)}
    }
  }
  let best:CountdownBox|null=null,bestScore=.8
  for(const {box} of candidates)for(const ds of [-.06,0,.06])for(let dy=-3;dy<=3;dy++)for(let dx=-3;dx<=3;dx++){
    const candidate={x:box.x+dx,y:box.y+dy,scale:box.scale+ds},score=headerScore(frame,candidate)
    if(score>bestScore&&readCountdown(frame,candidate)){bestScore=score;best=candidate}
  }
  return best
}

/** The display counts seconds straight through 60, without a minutes field. */
export function readCountdown(frame:PixelFrame,box:CountdownBox):CountdownReading|null{
  if(headerScore(frame,box)<(box.scale<1?.8:.85))return null
  // Coordinates are relative to the clock label. A full-width tens digit
  // starts at x=78. Starting at 86 clips the left strokes of 6, 8 and 9,
  // so even a sequence of perfectly decreasing reads can be a minute early.
  const left=70,w=170-left,h=32,mask:number[][]=[]
  for(let y=0;y<h;y++){
    const row:number[]=[]
    for(let x=0;x<w;x++){
      const px=Math.round(box.x+(left+x)*box.scale),py=Math.round(box.y+(1+y)*box.scale)
      if(px<0||py<0||px>=frame.width||py>=frame.height){row.push(0);continue}
      const i=(py*frame.width+px)*4,r=frame.data[i],g=frame.data[i+1],b=frame.data[i+2]
      row.push(Number(Math.min(r,g)>145&&b<Math.min(r,g)+35&&Math.abs(r-g)<85))
    }
    mask.push(row)
  }
  const groups:number[][]=[]
  for(let x=0;x<w;x++)if(mask.some(row=>row[x])){
    if(!groups.length||x>groups[groups.length-1].at(-1)!+1)groups.push([])
    groups.at(-1)!.push(x)
  }
  let text='',quality=1
  for(const xs of groups){
    const ys=mask.flatMap((row,y)=>xs.some(x=>row[x])?[y]:[]),x=xs[0],y=ys[0],height=ys.at(-1)!-y+1,width=xs.length
    if(x===0)return null // A clipped prefix is ambiguous.
    if(height<=8&&width<=8&&y>=23){text+='.';continue}
    if(height<21||width>20)return null
    const bits=Array.from({length:180},(_,i)=>mask[y+Math.min(height-1,Math.floor((Math.floor(i/10)+.5)*height/18))][x+Math.min(width-1,Math.floor((i%10+.5)*width/10))])
    const scores=Array.from({length:10},(_,digit)=>({digit,score:Math.max(...COUNTDOWN_DIGITS.filter(m=>m.digit===digit).map(m=>1-bits.reduce((sum,bit,i)=>sum+Math.abs(bit-Number(m.mask[i])),0)/180-Math.abs(width/height-m.aspect)*.18))})).sort((a,b)=>b.score-a.score)
    if(scores[0].score<.84||scores[0].score-scores[1].score<.025)return null
    text+=scores[0].digit;quality=Math.min(quality,scores[0].score)
  }
  // Accept a whole-second reading only at the units position. A stray
  // fraction left visible by an overlay must never become a new timer.
  const rightEdge=left+(groups.at(-1)?.at(-1)??-1)
  const wholeSeconds=/^\d{1,3}$/.test(text)&&Math.abs(rightEdge-114)<=4
  if(!wholeSeconds&&!/^\d{1,3}\.\d{2}$/.test(text))return null
  const seconds=Number(text),{scale}=box
  return {seconds,wholeSeconds,box,score:quality,roi:{x:(box.x-8*scale)/frame.width,y:(box.y-8*scale)/frame.height,width:204*scale/frame.width,height:54*scale/frame.height}}
}

export interface CountdownClock { expiresAt:number|null; lastReadAt:number|null; lastSeconds:number|null; pendingEnd:number|null; confirmations:number; valid:boolean; cycle:number; alerted:boolean }
export const emptyCountdownClock=():CountdownClock=>({expiresAt:null,lastReadAt:null,lastSeconds:null,pendingEnd:null,confirmations:0,valid:false,cycle:0,alerted:false})

const END_TOLERANCE_MS = 650
const FRAME_JITTER_MS = 150
const TENS_JUMP_MS = 10_000 - END_TOLERANCE_MS

// pendingEnd belongs to the current run of OCR readings. Only a confirmed run
// can set expiresAt, which then keeps time independently of further samples.
export function advanceCountdown(previous: CountdownClock, seconds: number | null, now: number, wholeSeconds = false): CountdownClock {
  const deadline = previous.expiresAt
  const running = previous.valid && deadline !== null && now < deadline
  if (seconds === null) return { ...previous, valid: running, confirmations: 0, pendingEnd: null }
  if (!Number.isFinite(seconds) || seconds < 0 || seconds >= 1000) {
    return { ...previous, valid: false, confirmations: 0, pendingEnd: null }
  }

  const end = now + Math.round(seconds * 1000)
  const gap = previous.lastReadAt === null ? Infinity : now - previous.lastReadAt
  // A masked leading digit can produce several consistent, but much shorter,
  // readings. Compare deadlines so a real 60s gap between frames is harmless.
  // Retain this guard even if a duplicate frame temporarily paused the alarm.
  if (deadline !== null && deadline - end >= TENS_JUMP_MS) {
    return { ...previous, confirmations: 0, pendingEnd: null }
  }
  // Integer seconds naturally repeat at the 300ms sample rate. Measure from
  // the first sighting and do not let repeated frames move the deadline.
  if (wholeSeconds && previous.pendingEnd !== null && seconds === previous.lastSeconds && gap < 1000 + FRAME_JITTER_MS) {
    return previous
  }
  const consistent = gap < 2500 && previous.pendingEnd !== null &&
    Math.abs(end - previous.pendingEnd) < END_TOLERANCE_MS &&
    previous.lastSeconds !== null && seconds < previous.lastSeconds - .05
  const confirmations = consistent ? previous.confirmations + 1 : 0
  const sample = { lastReadAt: now, lastSeconds: seconds, pendingEnd: end, confirmations }
  if (confirmations < 2) {
    // Minor outliers need a second conflicting reading before we pause.
    const frozen = previous.pendingEnd !== null && seconds === previous.lastSeconds
    const conflict = deadline !== null && previous.pendingEnd !== null &&
      Math.abs(previous.pendingEnd - deadline) >= END_TOLERANCE_MS && Math.abs(end - deadline) >= END_TOLERANCE_MS
    // If the leading digit reappears just before an alarm, suspend that alarm
    // immediately rather than letting it fire during the confirmation window.
    const longer = deadline !== null && end - deadline >= TENS_JUMP_MS
    return { ...previous, ...sample, valid: running && !frozen && !conflict && !longer }
  }

  // Keep the existing timeout through normal frame jitter. Correct a drift
  // only when two consecutive readings agree on the changed deadline.
  const sameCycle = deadline !== null && Math.abs(end - deadline) < 1800
  const correct = deadline !== null && Math.abs(end - deadline) > FRAME_JITTER_MS &&
    previous.pendingEnd !== null && Math.abs(end - previous.pendingEnd) <= FRAME_JITTER_MS
  const expiresAt = sameCycle && !correct ? deadline : end
  return {
    ...sample, valid: expiresAt > now, expiresAt,
    cycle: previous.cycle + (sameCycle ? 0 : 1), alerted: sameCycle && previous.alerted,
  }
}

export function takeCountdownAlert(clock: CountdownClock, threshold: number, now: number): boolean {
  if (!clock.valid || clock.alerted || clock.expiresAt === null || clock.lastReadAt === null) return false
  const remaining = clock.expiresAt - now
  // Zero means "at expiry". Allow a little scheduling jitter only in this mode.
  if (remaining > threshold * 1000 || (threshold === 0 ? remaining < -500 : remaining <= 0)) return false
  clock.alerted = true
  return true
}
