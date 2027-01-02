import { BUFF_OVERLAY_DIGITS } from './buffOverlayDigitModel'
import { BUFF_SMALL_DIGITS } from './buffSmallDigitModel'
import { BUFF_POTION_DIGITS } from './buffPotionDigitModel'
import type { PixelFrame } from './analysis'
export type BuffTarget = 'potion' | 'union-wealth'
export const BUFF_NAMES: Record<BuffTarget,string> = {potion:'비약','union-wealth':'유니온의 부'}
export interface BuffMatch { target: BuffTarget; x:number; y:number; size:number; score:number }
// The small captured Union icon has different antialiasing from the original
// reference. Keep captured variants; classification must still beat lookalikes.
const positiveTiles=(tile:number)=>tile===0?[0,6]:[1,7,8,9,10]
const negativeTiles=(tile:number)=>tile===0?[2]:[3,4,5]
const luma=(data:Uint8ClampedArray,index:number)=>(data[index]+data[index+1]*2+data[index+2])/4
const neutralPixel=(r:number,g:number,b:number)=>{
  const low=Math.min(r,g,b)
  return low>=65&&Math.max(r,g,b)-low<85
}
const capColor=(tile:number,r:number,g:number,b:number)=>tile===0
  ? g>r+6&&b>r+10&&g>b*.6&&b>g*.65&&Math.max(r,g,b)>40
  : Math.min(r,g)>b+10&&Math.max(r,g)>80
const capPalette=[
  {xs:[.1,.15,.2,.25,.3],ys:[.08,.13,.18,.23,.28],minimum:4},
  {xs:[.2,.35,.5,.65,.8],ys:[.1,.17,.24],minimum:3},
]
function neutralFrame(frame:PixelFrame,x:number,y:number,size:number):boolean{
  let count=0
  for(const [px,py] of [[.1,.1],[.9,.1],[.9,.9],[.1,.9]]){
    const i=((y+Math.floor(py*size))*frame.width+x+Math.floor(px*size))*4
    if(neutralPixel(frame.data[i],frame.data[i+1],frame.data[i+2]))count++
  }
  return count>=2
}
function paletteMatches(frame:PixelFrame,tile:number,x:number,y:number,size:number):boolean{
  const {xs,ys,minimum}=capPalette[tile]
  let count=0,redMinusGreen=0
  for(const py of ys)for(const px of xs){
    const i=((y+Math.floor(py*size))*frame.width+x+Math.floor(px*size))*4,r=frame.data[i],g=frame.data[i+1],b=frame.data[i+2]
    if(capColor(tile,r,g,b))count++
    redMinusGreen+=r-g
  }
  if(count<minimum)return false
  // Yellow-green also passes the gold brightness check. The neighboring green
  // Union icon has a consistently greener cap, even under a yellow timer.
  if(tile===1)return redMinusGreen>=-180
  count=0
  for(const py of [.73,.77,.81,.85,.89])for(const px of [.48,.56,.64,.72,.8,.88]){
    const i=((y+Math.floor(py*size))*frame.width+x+Math.floor(px*size))*4,r=frame.data[i],g=frame.data[i+1],b=frame.data[i+2]
    if(Math.min(r,g)>b+8&&Math.max(r,g)>55)count++
  }
  return count>=2
}
function patchCorrelation(frame:PixelFrame,templates:PixelFrame,tile:number,x:number,y:number,size:number,bottom:boolean,stride=1):number{
  let a=0,b=0,aa=0,bb=0,ab=0,n=0
  for(let py=bottom?23:2;py<(bottom?30:10);py+=stride)for(let px=bottom?14:3;px<(bottom?28:29);px+=stride){
    const i=((y+Math.floor((py+.5)*size/32))*frame.width+x+Math.floor((px+.5)*size/32))*4,j=(py*templates.width+tile*32+px)*4
    const va=luma(frame.data,i),vb=luma(templates.data,j)
    a+=va;b+=vb;aa+=va*va;bb+=vb*vb;ab+=va*vb;n++
  }
  return (ab-a*b/n)/Math.sqrt(Math.max(.001,(aa-a*a/n)*(bb-b*b/n)))
}
function structuralClass(frame:PixelFrame,templates:PixelFrame,tiles:number[],x:number,y:number,size:number){
  let best={top:-1,bottom:-1,score:-1}
  for(const tile of tiles)if((tile+1)*32<=templates.width){
    const top=patchCorrelation(frame,templates,tile,x,y,size,false),bottom=patchCorrelation(frame,templates,tile,x,y,size,true),score=top*.6+bottom*.4
    if(score>best.score)best={top,bottom,score}
  }
  return best
}
/** Timer pixels never contribute to identity: compare cap/emblem and lower
 * bottle contents or Roman numeral, with brightness-normalized local contrast. */
function identityScore(frame:PixelFrame,templates:PixelFrame,tile:number,x:number,y:number,size:number):number{
  if(!neutralFrame(frame,x,y,size)||!paletteMatches(frame,tile,x,y,size))return 0
  let match=structuralClass(frame,templates,tile===0?[0,6]:[1,7],x,y,size)
  let shadedMatch=false
  if(tile===1){
    const shaded=structuralClass(frame,templates,[8,9,10],x,y,size)
    // The countdown gets dimmer against changing game backgrounds. Keep the
    // shaded match when both patches agree and clearly beat the lookalikes.
    if(shaded.top>=.74&&shaded.bottom>=.72&&shaded.score>=.78&&shaded.score>match.score){match=shaded;shadedMatch=true}
  }
  if(match.top<.5||match.bottom<(tile===0?.4:.35)||match.score<(tile===0?.6:.64))return 0
  const other=structuralClass(frame,templates,negativeTiles(tile),x,y,size)
  // A small sub-ten-minute overlay changes the Union icon's lower pattern. Accept
  // that partial match only with a much stronger cap and lookalike separation.
  const clearUnionCap=tile===1&&size<=36&&match.top>=.8&&match.bottom>=.35&&match.score>=.64&&match.score-other.score>=.2
  if(!clearUnionCap&&(match.top<.5||match.bottom<(tile===0?.4:.55)||match.score<(tile===0?.6:.65)))return 0
  if(match.score-other.score<(tile===0?.008:shadedMatch?.12:.05))return 0
  return match.score
}
// Sample every third pixel of the same 32px cap used by patchCorrelation.
const capPoints:{x:number;y:number}[]=[]
for(let y=2;y<10;y+=3)for(let x=3;x<29;x+=3)capPoints.push({x,y})

/** Both targets share a brightness map, neutral mask and rim proposals.
 * The low two bits of each color byte represent the two cap palettes. */
function prepareSearch(frame:PixelFrame,targets:BuffTarget[]){
  const potion=targets.includes('potion'),union=targets.includes('union-wealth')
  const brightness=new Uint16Array(frame.width*frame.height)
  const neutral=new Uint8Array(brightness.length)
  const color=new Uint8Array(brightness.length)
  for(let pixel=0;pixel<brightness.length;pixel++){
    const i=pixel*4,r=frame.data[i],g=frame.data[i+1],b=frame.data[i+2]
    brightness[pixel]=r+2*g+b
    neutral[pixel]=Number(neutralPixel(r,g,b))
    color[pixel]=Number(potion&&capColor(0,r,g,b)) | (Number(union&&capColor(1,r,g,b))<<1)
  }
  return {brightness,neutral,color}
}

function preparePatches(templates:PixelFrame,tile:number){
  return positiveTiles(tile).filter(index=>(index+1)*32<=templates.width).map(index=>{
    const samples=capPoints.map(({x,y})=>luma(templates.data,(y*templates.width+index*32+x)*4))
    const mean=samples.reduce((a,b)=>a+b,0)/samples.length
    const norm=Math.sqrt(samples.reduce((sum,value)=>sum+(value-mean)**2,0))
    return {index,weights:Float32Array.from(samples,v=>(v-mean)/(norm||1))}
  })
}

// Try native size first. On small resized icons even a one-pixel gap in
// the search can miss both edges, so cover every size from 27 to 46.
const BUFF_SIZES=[
  32,20,24,27,28,29,30,31,33,34,35,36,37,38,39,40,41,42,43,44,45,46,48,52,56,60,64,
]

/**
 * A buff tile has dark horizontal rims even with digits over the icon.
 * Locate the middle of likely rims once, then reuse them at every icon size.
 * This is only a search shortcut. A hit still needs the palette, template,
 * lookalike and consecutive-frame checks. Periodic dense retries cover faint
 * borders in the usual buff list.
 */
function possibleBuffRims(frame:PixelFrame,brightness:Uint16Array){
  const {width,height}=frame
  const starts:number[]=[]
  const bottoms=new Uint8Array(brightness.length)
  const lastRow=new Int32Array(width).fill(-1)
  for(let y=1;y<height-1;y++){
    let hits=0,reverse=0
    const offset=y*width
    for(let x=0;x<width;x++){
      const i=offset+x
      const delta=brightness[i+width]-brightness[i-width]
      hits+=Number(delta>=22*4)
      reverse+=Number(delta<=-15*4)
      if(x>=13){
        const out=brightness[i+width-13]-brightness[i-width-13]
        hits-=Number(out>=22*4)
        reverse-=Number(out<=-15*4)
      }
      const mid=x-6
      if(x>=12&&reverse>=8){
        // Allow for antialiasing and rounding of the lower edge.
        for(let d=-1;d<=6&&y+d<height;d++)bottoms[(y+d)*width+mid]=1
      }
      if(x<12||hits<10)continue
      // The measured rim can sit a few pixels above/below the template.
      for(let row=Math.max(lastRow[mid]+1,y-3);row<=Math.min(y+3,height-20);row++){
        starts.push(row*width+mid)
        lastRow[mid]=row
      }
    }
  }
  return {starts,bottoms}
}

/** A global shortlist can fill up with lookalikes in a wide capture. Check
 * likely locations with sparse samples, then use the same full identity tests
 * as live tracking. The timer itself never contributes to the search. */
export function matchBuffs(frame:PixelFrame,templates:PixelFrame,targets:BuffTarget[]=['potion','union-wealth'],framedOnly=false):BuffMatch[]{
  const result:BuffMatch[]=[]
  if(!targets.length)return result
  const {brightness,neutral,color}=prepareSearch(frame,targets)
  const rims=framedOnly?possibleBuffRims(frame,brightness):null
  for(const target of ['potion','union-wealth'] as const){
    if(!targets.includes(target))continue
    const tile=target==='potion'?0:1
    const patches=preparePatches(templates,tile)
    const {xs,ys,minimum}=capPalette[tile]
    const values=new Float32Array(capPoints.length)
    let best:BuffMatch|null=null
    for(const size of BUFF_SIZES){
      if(size>frame.width||size>frame.height)continue
      const offset=(x:number,y:number)=>Math.floor(y*size)*frame.width+Math.floor(x*size)
      const nw=offset(.1,.1),ne=offset(.9,.1),sw=offset(.1,.9),se=offset(.9,.9)
      const palette=ys.flatMap(y=>xs.map(x=>offset(x,y)))
      const cap=capPoints.map(({x,y})=>offset((x+.5)/32,(y+.5)/32))
      const half=Math.round(size/2)
      const columns=frame.width-size+1,rows=frame.height-size+1
      const count=rims?rims.starts.length:columns*rows
      for(let n=0;n<count;n++){
        const center=rims?rims.starts[n]:0
        if(rims&&!rims.bottoms[center+size*frame.width])continue
        const x=rims?center%frame.width-half:n%columns
        const y=rims?Math.floor(center/frame.width):Math.floor(n/columns)
        if(x<0||x>=columns||y>=rows)continue
        const start=y*frame.width+x
        if(neutral[start+nw]+neutral[start+ne]+neutral[start+sw]+neutral[start+se]<2)continue
        let colored=0
        for(let i=0;i<palette.length&&colored<minimum;i++)colored+=(color[start+palette[i]]>>tile)&1
        if(colored<minimum)continue
        let total=0,squares=0
        for(let i=0;i<cap.length;i++){
          const value=brightness[start+cap[i]]
          values[i]=value
          total+=value
          squares+=value*value
        }
        const variance=squares-total*total/cap.length
        if(variance<=0)continue
        const norm=Math.sqrt(variance)
        for(const {index,weights} of patches){
          let dot=0
          for(let i=0;i<weights.length;i++)dot+=values[i]*weights[i]
          const top=dot/norm
          if(top<.45)continue
          const bottom=patchCorrelation(frame,templates,index,x,y,size,true,2)
          if(top*.6+bottom*.4<.5)continue
          const score=identityScore(frame,templates,tile,x,y,size)
          if(score>0&&(!best||score>best.score))best={target,x,y,size,score}
          break
        }
      }
      if(tile===1&&size===32&&best&&best.score>=.9)break
    }
    if(best)result.push(best)
  }
  return result
}

interface TimedRead { at: number; seconds: number }
interface MinuteRead extends TimedRead { confirmed: boolean }

export interface BuffClock {
  expiresAt: number | null
  lastReadAt: number | null
  lastNumberAt: number | null
  pendingEnd: number | null
  lastNumber: number | null
  minute: MinuteRead | null
  beforeJump?: TimedRead
  drops: number
  valid: boolean
  cycle: number
  error: string | null
}
export const emptyBuffClock=():BuffClock=>({expiresAt:null,lastReadAt:null,lastNumberAt:null,pendingEnd:null,lastNumber:null,minute:null,drops:0,valid:false,cycle:0,error:null})

const DROP_WARNING = '남은 시간이 갑자기 줄어 다시 확인 중 · 알림 보류'
function clearSeconds(clock: BuffClock): BuffClock {
  return { ...clock, pendingEnd: null, lastNumber: null, lastNumberAt: null, drops: 0 }
}

/** Minutes can veto an implausible drop but never start an alert clock. One
 * isolated read gets a short lifetime. Two consistent, decreasing readings
 * protect against an entire minute of plausible-looking seconds suffixes. */
function recentMinute(clock: BuffClock, now: number) {
  const last = clock.minute
  if (!last || now < last.at || now - last.at > (last.confirmed ? 60_000 : 10_000)) return null
  return last
}

/** An icon/minute label alone never starts a clock. Require two observed second
 * decrements with a consistent deadline; unreadable or stale samples cannot alert. */
export function advanceBuffClock(previous:BuffClock,seconds:number|null,now:number):BuffClock{
  // Keep one recovery point while a possible renewal starts its own sequence.
  // Only the very next reading can rejoin the old, confirmed countdown.
  const saved = previous.beforeJump
  if (saved && seconds !== null && seconds < saved.seconds && now >= saved.at && now - saved.at <= 4000
    && Math.abs(now + seconds * 1000 - (saved.at + saved.seconds * 1000)) <= 1800) {
    if (seconds >= 60) {
      previous = { ...previous, minute: { ...saved, confirmed: true } }
    } else if (saved.seconds < 60 && previous.expiresAt !== null) {
      previous = { ...previous, lastNumber: saved.seconds, lastNumberAt: saved.at, pendingEnd: previous.expiresAt, drops: 2 }
    }
  }
  const minute = recentMinute(previous, now)
  const next: BuffClock = { ...previous, minute, beforeJump: undefined, valid: false, lastReadAt: now, error: null }
  // Missing samples disable alerts without extending the last trusted read.
  const recent=previous.lastNumberAt!==null&&now>=previous.lastNumberAt&&now-previous.lastNumberAt<=4000
  if(seconds===null)return recent ? next : clearSeconds(next)
  if(!Number.isInteger(seconds)||seconds<0||seconds>=6000)return clearSeconds(next)
  const end=now+seconds*1000
  const earlyMs = minute ? minute.at + minute.seconds * 1000 - end : 0
  if (earlyMs >= 5000) {
    // One spurious minute label must not suppress a return to an already
    // confirmed last-minute countdown. A renewed, confirmed buff takes priority.
    if (minute?.confirmed || seconds >= 60 || previous.expiresAt === null || Math.abs(previous.expiresAt - end) > 1800) {
      return clearSeconds({ ...next, error: DROP_WARNING })
    }
    next.minute = null
  }
  if (seconds >= 60) {
    if (minute?.confirmed && earlyMs <= -5000) next.beforeJump = minute
    const consistent = minute && Math.abs(earlyMs) <= 1800
    const confirmed = !!consistent && (minute.confirmed || seconds < minute.seconds)
    return clearSeconds({ ...next, minute: { at: now, seconds, confirmed } })
  }
  // A transient glyph error must not move an established warning earlier.
  if(previous.expiresAt!==null&&end<previous.expiresAt-1800){
    return {...next,error:DROP_WARNING}
  }
  if (previous.valid && recent && previous.expiresAt !== null && end - previous.expiresAt >= 5000
    && previous.lastNumber !== null && previous.lastNumberAt !== null && previous.drops === 2) {
    next.beforeJump = { at: previous.lastNumberAt, seconds: previous.lastNumber }
  }
  next.lastNumberAt=now
  const fresh=recent
  const consistent=fresh&&previous.pendingEnd!==null&&Math.abs(end-previous.pendingEnd)<=1800&&previous.lastNumber!==null&&seconds<=previous.lastNumber
  if(!consistent)return {...next,pendingEnd:end,lastNumber:seconds,drops:0}
  // A repeated frame is not a new deadline. Averaging it on every poll lets
  // a frozen zero drift forward until it looks like a fresh buff cycle.
  const decreased=seconds<previous.lastNumber!
  next.pendingEnd=decreased?(previous.pendingEnd!+end)/2:previous.pendingEnd!
  next.drops=Math.min(2,previous.drops+Number(decreased))
  next.lastNumber=seconds
  if(next.drops>=2){
    next.minute=null
    next.valid=true
    const renewed=previous.expiresAt===null||Math.abs(next.pendingEnd-previous.expiresAt)>4000
    next.cycle=renewed?previous.cycle+1:previous.cycle
    next.expiresAt=renewed?next.pendingEnd:previous.expiresAt
  }
  return next
}
export const BUFF_ALERT_WINDOW_MS = 10_000
export interface BuffAlertItem { id:string; name:string; expiresAt:number; cycle:number; warnBeforeSec:number }
export function clusterBuffAlerts(items:BuffAlertItem[],now:number,notified:Set<string>,windowMs=BUFF_ALERT_WINDOW_MS,history:{expiresAt:number;warnBeforeSec:number}[]=[]):BuffAlertItem[][]{
  const remaining=items.filter(item=>!notified.has(`${item.id}:${item.cycle}`)).sort((a,b)=>a.expiresAt-b.expiresAt)
  const groups:BuffAlertItem[][]=[]
  while(remaining.length){
    const first=remaining.shift()!,group=[first]
    for(let i=0;i<remaining.length;){const item=remaining[i];if(item.warnBeforeSec===first.warnBeforeSec&&item.expiresAt-first.expiresAt<=windowMs){group.push(item);remaining.splice(i,1)}else i++}
    if(first.expiresAt-now<=first.warnBeforeSec*1000){
      const alreadyGrouped=history.some(event=>event.warnBeforeSec===first.warnBeforeSec&&Math.abs(event.expiresAt-first.expiresAt)<=windowMs)
      for(const item of group)notified.add(`${item.id}:${item.cycle}`)
      if(!alreadyGrouped){groups.push(group);history.push({expiresAt:first.expiresAt,warnBeforeSec:first.warnBeforeSec});if(history.length>128)history.shift()}
    }
  }
  return groups
}

/** Identity check for a previously found slot while the large countdown covers
 * its centre. A position alone is never enough to keep a target alive. */
export function scoreBuffEdges(frame:PixelFrame,templates:PixelFrame,match:BuffMatch):number{
  const tile=match.target==='potion'?0:1
  return identityScore(frame,templates,tile,match.x,match.y,match.size)
}

export function verifyBuffEdges(frame:PixelFrame,templates:PixelFrame,match:BuffMatch):boolean{
  return scoreBuffEdges(frame,templates,match)>0
}

/** Recheck nearby slots after a row reorder before running a full-frame search.
 * Every candidate must pass the same current-frame identity gates. */
export function relocateBuff(frame:PixelFrame,templates:PixelFrame,previous:BuffMatch):BuffMatch|null{
  const {x:ox,y:oy,size:side,target}=previous,tile=target==='potion'?0:1
  let best:BuffMatch|null=null
  function search(size:number,cx:number,cy:number,rx:number,ry:number){
    const right=Math.min(frame.width-size,cx+rx),bottom=Math.min(frame.height-size,cy+ry)
    for(let y=Math.max(0,cy-ry);y<=bottom;y++)for(let x=Math.max(0,cx-rx);x<=right;x++){
      const score=identityScore(frame,templates,tile,x,y,size)
      if(score>0&&(!best||score>best.score))best={target,x,y,size,score}
    }
  }
  search(side,ox,oy,side,side*2)
  // The same icon can round to a different size after moving one row.
  // Only check adjacent sizes near the expected slots on the main thread.
  if(!best)for(const size of [side-1,side+1]){
    if(!BUFF_SIZES.includes(size))continue
    for(let row=-2;row<=2;row++)for(let col=-1;col<=1;col++){
      search(size,ox+col*side,oy+row*side,2,2)
    }
  }
  return best
}

/** White lower-left minute labels rule out an ending-soon yellow seconds clock. */
export function hasWhiteMinuteLabel(frame:PixelFrame,match:Pick<BuffMatch,'x'|'y'|'size'>):boolean{
  const {x:ox,y:oy,size}=match,reach=Math.max(1,Math.round(size/32))
  let contrast=0
  for(let y=Math.floor(size*.64);y<Math.floor(size*.98);y++)for(let x=Math.floor(size*.02);x<Math.floor(size*.34);x++){
    const px=ox+x,py=oy+y
    if(px<0||py<0||px>=frame.width||py>=frame.height)continue
    const i=(py*frame.width+px)*4,r=frame.data[i],g=frame.data[i+1],b=frame.data[i+2]
    if(Math.min(r,g,b)<190||Math.max(r,g,b)-Math.min(r,g,b)>60)continue
    let dark=false
    for(let dy=-reach;dy<=reach&&!dark;dy++)for(let dx=-reach;dx<=reach;dx++){
      const xx=px+dx,yy=py+dy
      if(xx<0||yy<0||xx>=frame.width||yy>=frame.height)continue
      const n=(yy*frame.width+xx)*4
      if(Math.max(frame.data[n],frame.data[n+1],frame.data[n+2])<85){dark=true;break}
    }
    if(dark)contrast++
  }
  return contrast>=Math.max(4,size*size*.003)
}
export interface BuffIdentity {candidate:BuffMatch|null;frames:number}
export function advanceBuffIdentity(previous:BuffIdentity,found:BuffMatch|null):BuffIdentity{
  if(!found)return {candidate:null,frames:0}
  const old=previous.candidate
  const same=old&&old.target===found.target&&Math.min(old.size,found.size)/Math.max(old.size,found.size)>=.72
  return {candidate:found,frames:same?Math.min(2,previous.frames+1):1}
}

export interface DigitModel {digit:string;aspect:number;mask:number[]}
export interface BuffTimeReading {seconds:number;display:string;format:'seconds'|'minutes-seconds';score:number}
type TimeCandidate = BuffTimeReading & { partial?: true }
type BuffTimeRegion=Pick<BuffMatch,'x'|'y'|'size'>&{target?:BuffTarget}

// With the faint top row gone, a compact 8 has two loops in nine rows.
// Scale a clean glyph once, using the same 10×16 grid as the captured digits.
const compactEight = [
  '.####.', '##..##', '##..##', '######', '.####.', '##..##', '##..##', '##..##', '.####.',
]
const compactUnionDigits: DigitModel[] = [
  ...BUFF_OVERLAY_DIGITS,
  // Let the open left side of a small 3 compete with the overlay 9.
  ...BUFF_SMALL_DIGITS.filter(model => model.digit === '3'),
  {
    digit: '8', aspect: 6 / 9,
    mask: Array.from({ length: 160 }, (_, i) => {
      const row = Math.floor((Math.floor(i / 10) + .5) * 9 / 16)
      const col = Math.floor((i % 10 + .5) * 6 / 10)
      return Number(compactEight[row][col] === '#')
    }),
  },
]

/** Read explicit yellow mm:ss separately from unlabelled yellow seconds. White minute labels are excluded. */
function readBuffTimeAtBox(frame:PixelFrame,match:BuffTimeRegion,models:DigitModel[],yellowThreshold=95,evidence?:{colon:boolean;rawColon?:boolean;iconX:number},textBand=false):TimeCandidate|null{
  const {size,x:originX,y:originY}=match,w=Math.round(size),h=w,mask=new Uint8Array(w*h),seen=new Uint8Array(w*h)
  const unionTimer=match.target==='union-wealth'
  for(let y=textBand?Math.round(h*.34):Math.floor(h*.29);y<(textBand?Math.round(h*.66):Math.floor(h*.83));y++)for(let x=Math.floor(w*.05);x<Math.floor(w*.95);x++){
    const i=((originY+y)*frame.width+originX+x)*4,r=frame.data[i],g=frame.data[i+1],b=frame.data[i+2]
    mask[y*w+x]=Number(r>yellowThreshold&&g>yellowThreshold&&Math.abs(r-g)<70&&Math.min(r,g)-b>12)
  }
  const boxes:{x:number;y:number;width:number;height:number}[]=[],dots:{x:number;y:number;width:number;height:number}[]=[]
  for(let i=0;i<mask.length;i++){
    if(!mask[i]||seen[i])continue
    const queue=[i];seen[i]=1;let left=w,right=0,top=h,bottom=0
    for(let head=0;head<queue.length;head++){
      const p=queue[head],x=p%w,y=Math.floor(p/w);left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y)
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){const nx=x+dx,ny=y+dy,n=ny*w+nx;if(nx>=0&&nx<w&&ny>=0&&ny<h&&mask[n]&&!seen[n]){seen[n]=1;queue.push(n)}}
    }
    const width=right-left+1,height=bottom-top+1
    if(height>=h*.17&&height<=h*.6&&width<w*.4&&queue.length>=Math.max(4,8*(w/44)**2)&&top>=h*.27&&bottom+1<=h*.81)boxes.push({x:left,y:top,width,height})
    else if(height>=h*.03&&height<=h*.11&&width>=w*.025&&width<=w*.13&&queue.length>=Math.max(1,Math.min(3,Math.round(3*(w/44)**2))))dots.push({x:left,y:top,width,height})
  }
  boxes.sort((a,b)=>a.x-b.x)
  const textBoxes=boxes.filter(b=>b.width>=size*.07&&b.height>=size*.2&&b.y+b.height<=size*.74)
  const separators=dots.flatMap((a,i)=>dots.slice(i+1).flatMap(b=>{
    const upper=a.y<b.y?a:b,lower=a.y<b.y?b:a
    const gap=lower.y-upper.y
    const x=(upper.x+lower.x+upper.width/2+lower.width/2)/2,y=(upper.y+lower.y+upper.height/2+lower.height/2)/2
    const row=textBoxes.filter(box=>Math.abs(box.y+box.height/2-y)<=size*.13)
    // A centred m:ss or mm:ss label needs room for digits on both sides.
    // A pair of dots on the rim can line up with unrelated icon artwork.
    const clockLayout=x>=size*.25&&x<=size*.65&&row.some(box=>box.x+box.width<x)&&row.filter(box=>box.x>x).length>=2
    const pair=Math.abs((upper.x+upper.width/2)-(lower.x+lower.width/2))<=size*.04&&gap>=size*.07&&gap<=size*.2&&upper.y>=size*.33&&lower.y+lower.height<=size*.7
    // A broken yellow stroke can leave two dots inside a digit. Only let a
    // separator veto other exposures when the surrounding digits form a clock.
    if(pair&&(!match.target||clockLayout)&&evidence)evidence.colon=true
    return pair?[x]:[]
  }))
  if(separators.length&&evidence)evidence.rawColon=true
  if(separators.length>1)return null
  const whiteMinutes=hasWhiteMinuteLabel(frame,match)
  if(whiteMinutes&&!separators.length)return null
  // Each font has its own text band. A wider band for the large overlay must
  // not introduce gold icon artwork into the legacy seconds-only reading.
  let best:TimeCandidate|null=null
  const overlay = unionTimer && w <= 36 ? compactUnionDigits : BUFF_OVERLAY_DIGITS
  const families = unionTimer ? [models, overlay, BUFF_SMALL_DIGITS]
    : match.target === 'potion' ? [models, overlay, BUFF_POTION_DIGITS] : [models, overlay]
  for(const [index,family] of families.entries()){
    const glyphs=boxes.filter(box=>index===0 ? box.y>=h*.32 : box.y>=h*.27&&box.y+box.height>=h*.59&&box.y+box.height<=h*.74)
    if(!glyphs.length||glyphs.length>4||Math.max(...glyphs.map(b=>b.y))-Math.min(...glyphs.map(b=>b.y))>size*.13)continue
    // A filtered-out digit on the same line must not turn 45 into 4.
    if(match.target&&!separators.length){
      const centre=glyphs.reduce((sum,b)=>sum+b.y+b.height/2,0)/glyphs.length
      const row=textBoxes.filter(b=>Math.abs(b.y+b.height/2-centre)<=size*.13)
      if(row.some(box=>!glyphs.includes(box)))continue
      // A gold strip on the Union rim can look like a leading 1 beside
      // a centred 9. Exclude the wide gap before preferring two-digit votes.
      if (unionTimer && glyphs.length === 2 && glyphs[1].x - glyphs[0].x - glyphs[0].width > w * .2) continue
      // A lone digit sits in the middle. At high thresholds the other half
      // of a two-digit timer can disappear completely, leaving e.g. 12 → 1.
      if(glyphs.length===1&&Math.abs(glyphs[0].x+glyphs[0].width/2-w/2)>w*.095)continue
    }
    let text='',quality=1
    for(const box of glyphs){
      const normalized=new Uint8Array(160)
      for(let y=0;y<16;y++)for(let x=0;x<10;x++)normalized[y*10+x]=mask[(box.y+Math.min(box.height-1,Math.floor((y+.5)*box.height/16)))*w+box.x+Math.min(box.width-1,Math.floor((x+.5)*box.width/10))]
      const scores=new Map<string,number>()
      // A narrow 6 with an open upper-right corner can match the overlay
      // zero when the top row rounds differently. Let both reference shapes
      // compete for the single minute digit, independently of the seconds font.
      const minuteDigit = match.target && index !== 0 && separators.length && glyphs.length === 3 && !text
      const references = minuteDigit ? family.concat(models.filter(m => m.digit === '6' || m.digit === '0')) : family
      for(const model of references){let error=0;for(let i=0;i<160;i++)error+=Math.abs(normalized[i]-model.mask[i]);const value=1-(error/160*.85+Math.min(1,Math.abs(box.width/box.height-model.aspect))*.15);scores.set(model.digit,Math.max(scores.get(model.digit)??0,value))}
      const ranked=[...scores].sort((a,b)=>b[1]-a[1])
      if(!ranked[0]||ranked[0][1]<.82||ranked[0][1]-(ranked[1]?.[1]??0)<.025){text='';break}
      // On the Union timer an 8 can score as a 9 even with a continuous
      // lower-left stroke (rows 10–12 of the 10×16 mask). Discard this vote
      // and require other exposures to identify the digit independently.
      if(unionTimer&&!separators.length&&ranked[0][0]==='9'&&normalized[101]&&normalized[111]&&normalized[121]){
        text=''
        break
      }
      text+=ranked[0][0];quality=Math.min(quality,ranked[0][1])
    }
    if(!text)continue
    let reading:TimeCandidate
    if(separators.length){
      const split=glyphs.filter(b=>b.x+b.width<separators[0]).length
      if(split<1||split>2||glyphs.length-split!==2)continue
      const minutes=Number(text.slice(0,split)),seconds=Number(text.slice(split))
      if(seconds>=60)continue
      reading={seconds:minutes*60+seconds,display:`${minutes}:${String(seconds).padStart(2,'0')}`,format:'minutes-seconds',score:quality}
    }else{
      if(glyphs.length>2||Number(text)>60)continue
      reading={seconds:Number(text),display:`${Number(text)}초`,format:'seconds',score:quality}
      // The two trailing digits of m:ss survive a hidden minute/colon.
      // Compare to the original icon centre, even on horizontal retries.
      if (match.target && glyphs.length === 2) {
        const centre = originX + (glyphs[0].x + glyphs[1].x + glyphs[1].width) / 2
        if (centre - (evidence?.iconX ?? originX) > w * .60) reading.partial = true
      }
    }
    if(whiteMinutes&&reading.seconds<=59)continue
    if(!best||reading.score>best.score)best=reading
  }
  return best
}
function ambiguousMinute(reading: BuffTimeReading) {
  const minutes = Math.floor(reading.seconds / 60)
  return reading.format === 'minutes-seconds' && (minutes === 2 || minutes === 7)
}

/** Border alignment can differ by a pixel after capture resizing. Retry
 * unreadable clocks and ambiguous small seconds with agreeing shifted reads. */
export function recognizeBuffTime(frame:PixelFrame,match:BuffTimeRegion,models:DigitModel[],rejected?:{partial?:BuffTimeReading; minute?:boolean}):BuffTimeReading|null{
  const evidence:{colon:boolean;rawColon?:boolean;iconX:number}={colon:false,iconX:match.x}
  const direct=readBuffTimeAtBox(frame,match,models,95,evidence)
  // A single exposure can confuse 7/2 at the minute position or close
  // the open top of a small 6. Stop early when a second level agrees.
  if (direct && !match.target && (match.size > 36 || direct.format === 'minutes-seconds')) return direct
  if (direct?.format === 'minutes-seconds') {
    const needsAgreement = ambiguousMinute(direct)
    if (!needsAgreement && direct.score >= .87) return direct
    const low = readBuffTimeAtBox(frame, match, models, 85, evidence)
    if (low?.seconds === direct.seconds) return direct
    const high = readBuffTimeAtBox(frame, match, models, 115, evidence)
    if (low?.format === 'minutes-seconds' && low.seconds === high?.seconds && low.seconds >= 60) return low
    if (!needsAgreement || high?.seconds === direct.seconds) return direct
  }
  const whiteMinutes=hasWhiteMinuteLabel(frame,match)
  if(whiteMinutes&&!evidence.rawColon)return null
  const votes=new Map<string,{reading:TimeCandidate;count:number;firstLevel:number;multipleLevels:boolean}>()
  const thresholds=match.target?[75,85,95,105,115,125,135,145,155]:[95,125,155]
  const bands=match.size<=36||match.target?[false,true]:[false]
  function collectVotes(x:number,levels?:Set<number>){
    if(x<0||x+match.size>frame.width)return
    // Retry on each axis separately. A faded icon with no digits should
    // not trigger a full grid of horizontal and vertical offsets.
    const vertical=x===match.x?[0,-1,1,-2,2]:[0]
    for(const textBand of bands)for(const threshold of thresholds)for(const dy of vertical){
      const shifted={...match,x,y:match.y+dy}
      if(shifted.y<0||shifted.y+shifted.size>frame.height)continue
      const reading=readBuffTimeAtBox(frame,shifted,models,threshold,evidence,textBand)
      if(!reading)continue
      const key=`${reading.format}:${reading.seconds}`,old=votes.get(key)
      votes.set(key, {
        reading: old && old.reading.score > reading.score ? old.reading : reading,
        count: (old?.count ?? 0) + 1,
        firstLevel: old?.firstLevel ?? threshold,
        multipleLevels: !!old && (old.multipleLevels || old.firstLevel !== threshold),
      })
      levels?.add(threshold)
    }
  }
  collectVotes(match.x)
  // A resized outline can be one pixel out of alignment with the text.
  // Retry only a blank read, never override conflicting digits or minutes.
  // Keep the verified slot fixed and require agreement across brightness levels.
  if(match.target&&!votes.size&&!whiteMinutes&&!evidence.colon){
    const levels=new Set<number>()
    collectVotes(match.x-1,levels)
    collectVotes(match.x+1,levels)
    if(votes.size!==1||levels.size<2)return null
  }
  const readings=[...votes.values()]
  const clockEvidence=evidence.colon||readings.some(v=>v.reading.format==='minutes-seconds')
  if(direct&&!clockEvidence&&!match.target)return direct
  // Captured seconds require agreement too: one threshold can confuse 7 with 2.
  // Prefer the complete layout across exposures. A partial 8 from 18 can
  // score perfectly on its own when the thin leading 1 disappears.
  const twoDigits=match.target&&readings.some(v=>v.count>=2&&v.reading.seconds>=10)
  const complete=readings.filter(({reading})=>clockEvidence
    ? reading.format==='minutes-seconds'
    : !twoDigits||reading.seconds>=10)
  // Repeating one exposure at different offsets is not independent evidence for 2/7.
  const agreed=complete.filter(v=>v.count>=2 && (!match.target || !ambiguousMinute(v.reading) || v.multipleLevels)).sort((a,b)=>b.count-a.count||b.reading.score-a.reading.score)
  const selected=agreed.length===1||agreed.length>1&&agreed[0].count>agreed[1].count?agreed[0].reading:null
  if (!selected && rejected && clockEvidence) rejected.minute = true
  if (selected?.partial) {
    if (rejected) rejected.partial = selected
    return null
  }
  // Repeated shifts of one weak potion glyph must not outvote a stronger,
  // conflicting shape. Hold this frame and wait for the next real observation.
  if(match.target==='potion'&&selected?.format==='seconds'&&complete.some(v=>v.reading.seconds!==selected.seconds&&v.reading.score>selected.score))return null
  return selected
}
/** Compatibility entry point: a colon clock must never become an integer such as 920. */
export function recognizeBuffDigits(frame:PixelFrame,match:BuffTimeRegion,models:DigitModel[]):{number:number;score:number}|null{
  const time=recognizeBuffTime(frame,match,models)
  return time?.format==='seconds'?{number:time.seconds,score:time.score}:null
}
