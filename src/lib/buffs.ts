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
function neutralFrame(frame:PixelFrame,x:number,y:number,size:number,coarse=false):boolean{
  let count=0
  for(const [px,py] of [[.1,.1],[.9,.1],[.9,.9],[.1,.9]]){
    const i=((y+Math.floor(py*size))*frame.width+x+Math.floor(px*size))*4
    const low=Math.min(frame.data[i],frame.data[i+1],frame.data[i+2]),high=Math.max(frame.data[i],frame.data[i+1],frame.data[i+2])
    if(low>=65&&high-low<85)count++
  }
  return count>=(coarse?1:2)
}
function paletteMatches(frame:PixelFrame,tile:number,x:number,y:number,size:number,coarse=false):boolean{
  let count=0
  if(tile===0){
    for(const py of [.08,.13,.18,.23,.28])for(const px of [.1,.15,.2,.25,.3]){
      const i=((y+Math.floor(py*size))*frame.width+x+Math.floor(px*size))*4,r=frame.data[i],g=frame.data[i+1],b=frame.data[i+2]
      if(g>r+6&&b>r+10&&g>b*.6&&b>g*.65&&Math.max(r,g,b)>40)count++
    }
    if(count<(coarse?2:4))return false
    count=0
    for(const py of [.73,.77,.81,.85,.89])for(const px of [.48,.56,.64,.72,.8,.88]){
      const i=((y+Math.floor(py*size))*frame.width+x+Math.floor(px*size))*4,r=frame.data[i],g=frame.data[i+1],b=frame.data[i+2]
      if(Math.min(r,g)>b+8&&Math.max(r,g)>55)count++
    }
    return count>=(coarse?1:2)
  }
  let redMinusGreen=0
  for(const py of [.1,.17,.24])for(const px of [.2,.35,.5,.65,.8]){
    const i=((y+Math.floor(py*size))*frame.width+x+Math.floor(px*size))*4,r=frame.data[i],g=frame.data[i+1],b=frame.data[i+2]
    if(Math.min(r,g)>b+10&&Math.max(r,g)>80)count++
    redMinusGreen+=r-g
  }
  // Yellow-green also passes the gold brightness check. The neighboring green
  // Union icon has a consistently greener cap, even under a yellow timer.
  return count>=(coarse?1:3)&&redMinusGreen>=(coarse?-300:-180)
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
function structuralClass(frame:PixelFrame,templates:PixelFrame,tiles:number[],x:number,y:number,size:number,stride=1){
  let best={top:-1,bottom:-1,score:-1}
  for(const tile of tiles)if((tile+1)*32<=templates.width){
    const top=patchCorrelation(frame,templates,tile,x,y,size,false,stride),bottom=patchCorrelation(frame,templates,tile,x,y,size,true,stride),score=top*.6+bottom*.4
    if(score>best.score)best={top,bottom,score}
  }
  return best
}
// Broad color agreement proposes locations only; final identity uses the
// unobscured structural patches and rejects similar icons independently.
function appearanceProposal(frame:PixelFrame,templates:PixelFrame,tiles:number[],x:number,y:number,size:number):number{
  let best=0
  for(const tile of tiles){
    if((tile+1)*32>templates.width)continue
    let error=0,n=0
    for(const py of [4,10,20,27])for(const px of [4,10,16,22,27]){
      const i=((y+Math.floor((py+.5)*size/32))*frame.width+x+Math.floor((px+.5)*size/32))*4,j=(py*templates.width+tile*32+px)*4
      for(let c=0;c<3;c++){error+=Math.abs(frame.data[i+c]-templates.data[j+c]);n++}
    }
    best=Math.max(best,1-error/(n*255))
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
/** Keep adjacent peaks from consuming the crowded buff search budget. */
function spreadProposals(items:{x:number;y:number;score:number}[],step:number){
  const selected:typeof items=[]
  items.sort((a,b)=>b.score-a.score)
  for(const item of items){
    if(selected.some(other=>Math.abs(item.x-other.x)<=step&&Math.abs(item.y-other.y)<=step))continue
    selected.push(item)
    if(selected.length===40)break
  }
  return selected
}
const BUFF_SIZES=[20,24,28,30,32,34,36,38,40,42,44,45,46,48,52,56,60,64]
const UNION_SIZES=[32,...BUFF_SIZES.filter(size=>size!==32)]

/** Search scale includes 60px icons produced by the 960px analysis resize. */
export function matchBuffs(frame:PixelFrame,templates:PixelFrame,targets:BuffTarget[]=['potion','union-wealth']):BuffMatch[]{
  const result:BuffMatch[]=[]
  for(let tile=0;tile<2;tile++){
    if(!targets.includes(tile===0?'potion':'union-wealth'))continue
    let best:BuffMatch|null=null
    for(const size of tile===1?UNION_SIZES:BUFF_SIZES){
      if(size>frame.width||size>frame.height)continue
      // At native 32px, a countdown can push the potion out of every coarse
      // shortlist. Check this one scale densely; final identity gates stay equal.
      if(tile===0&&size===32){
        for(let y=0;y<=frame.height-size;y++)for(let x=0;x<=frame.width-size;x++){
          const score=identityScore(frame,templates,tile,x,y,size)
          if(score>0&&(!best||score>best.score))best={target:'potion',x,y,size,score}
        }
        continue
      }
      const positives=positiveTiles(tile)
      const step=Math.max(2,Math.round(size/(size>=48?16:8))),proposals:{x:number;y:number;score:number}[]=[],colorProposals:{x:number;y:number;score:number}[]=[]
      for(let y=0;y<=frame.height-size;y+=step)for(let x=0;x<=frame.width-size;x+=step){
        if(!neutralFrame(frame,x,y,size,true)||!paletteMatches(frame,tile,x,y,size,true))continue
        const ranks=[(structuralClass(frame,templates,positives,x,y,size,3).score+1)/2,appearanceProposal(frame,templates,positives,x,y,size)]
        for(const [index,list] of [proposals,colorProposals].entries()){
          const value=ranks[index]
          if(value>=.45)list.push({x,y,score:value})
        }
      }
      const checked=new Set<number>()
      const crowded=tile===1
      const choose=(items:typeof proposals)=>crowded?spreadProposals(items,step):items.sort((a,b)=>b.score-a.score).slice(0,20)
      const radius=crowded?step*2:step
      for(const candidate of [...choose(proposals),...choose(colorProposals)])for(let dy=-radius;dy<=radius;dy++)for(let dx=-radius;dx<=radius;dx++){
        const x=candidate.x+dx,y=candidate.y+dy
        if(x<0||y<0||x+size>frame.width||y+size>frame.height)continue
        const key=y*frame.width+x
        if(checked.has(key))continue
        checked.add(key)
        const value=identityScore(frame,templates,tile,x,y,size)
        if(value>0&&(!best||value>best.score))best={target:tile===0?'potion':'union-wealth',x,y,size,score:value}
      }
      // Check the native Union size first so a strong match can start the
      // countdown without waiting for a sweep of every capture scale.
      if(tile===1&&size===32&&best&&best.score>=.9)break
    }
    if(best)result.push(best)
  }
  return result
}

export interface BuffClock { expiresAt:number|null; lastReadAt:number|null; lastNumberAt:number|null; pendingEnd:number|null; lastNumber:number|null; drops:number; valid:boolean; cycle:number; error:string|null }
export const emptyBuffClock=():BuffClock=>({expiresAt:null,lastReadAt:null,lastNumberAt:null,pendingEnd:null,lastNumber:null,drops:0,valid:false,cycle:0,error:null})
/** An icon/minute label alone never starts a clock. Require two observed second
 * decrements with a consistent deadline; unreadable or stale samples cannot alert. */
export function advanceBuffClock(previous:BuffClock,seconds:number|null,now:number):BuffClock{
  const next={...previous,valid:false,lastReadAt:now,error:null}
  // Missing samples disable alerts without extending the last trusted read.
  const recent=previous.lastNumberAt!==null&&now>=previous.lastNumberAt&&now-previous.lastNumberAt<=4000
  if(seconds===null){return recent?next:{...next,pendingEnd:null,lastNumber:null,lastNumberAt:null,drops:0}}
  if(!Number.isInteger(seconds)||seconds<0||seconds>59){return {...next,pendingEnd:null,lastNumber:null,lastNumberAt:null,drops:0}}
  const end=now+seconds*1000
  // A transient glyph error must not move an established warning earlier.
  if(previous.expiresAt!==null&&end<previous.expiresAt-1800){
    return {...next,error:'남은 시간이 갑자기 줄어 다시 확인 중 · 알림 보류'}
  }
  next.lastNumberAt=now
  const fresh=recent
  const consistent=fresh&&previous.pendingEnd!==null&&Math.abs(end-previous.pendingEnd)<=1800&&previous.lastNumber!==null&&seconds<=previous.lastNumber
  if(!consistent)return {...next,pendingEnd:end,lastNumber:seconds,drops:0}
  next.pendingEnd=(previous.pendingEnd!+end)/2
  next.drops=Math.min(2,previous.drops+Number(seconds<previous.lastNumber!))
  next.lastNumber=seconds
  if(next.drops>=2){
    next.valid=true
    const renewed=previous.expiresAt===null||Math.abs(next.pendingEnd-previous.expiresAt)>4000
    next.cycle=renewed?previous.cycle+1:previous.cycle
    next.expiresAt=renewed?next.pendingEnd:previous.expiresAt
  }
  return next
}
export interface BuffAlertItem { id:string; name:string; expiresAt:number; cycle:number; warnBeforeSec:number }
export function clusterBuffAlerts(items:BuffAlertItem[],now:number,notified:Set<string>,windowMs=3000,history:{expiresAt:number;warnBeforeSec:number}[]=[]):BuffAlertItem[][]{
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
export function verifyBuffEdges(frame:PixelFrame,templates:PixelFrame,match:BuffMatch):boolean{
  const tile=match.target==='potion'?0:1
  return identityScore(frame,templates,tile,match.x,match.y,match.size)>0
}

/** Recheck nearby slots after a row reorder before running a full-frame search.
 * Every candidate must pass the same current-frame identity gates. */
export function relocateBuff(frame:PixelFrame,templates:PixelFrame,previous:BuffMatch):BuffMatch|null{
  const {x:ox,y:oy,size,target}=previous,tile=target==='potion'?0:1
  let best:BuffMatch|null=null
  for(let y=Math.max(0,oy-size*2);y<=Math.min(frame.height-size,oy+size*2);y++)for(let x=Math.max(0,ox-size);x<=Math.min(frame.width-size,ox+size);x++){
    const score=identityScore(frame,templates,tile,x,y,size)
    if(score>0&&(!best||score>best.score))best={target,x,y,size,score}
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
type BuffTimeRegion=Pick<BuffMatch,'x'|'y'|'size'>&{target?:BuffTarget}
/** Read explicit yellow mm:ss separately from unlabelled yellow seconds. White minute labels are excluded. */
function readBuffTimeAtBox(frame:PixelFrame,match:BuffTimeRegion,models:DigitModel[],yellowThreshold=95,evidence?:{colon:boolean;rawColon?:boolean},textBand=false):BuffTimeReading|null{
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
    const clockLayout=row.some(box=>box.x+box.width<x)&&row.filter(box=>box.x>x).length>=2
    const pair=Math.abs((upper.x+upper.width/2)-(lower.x+lower.width/2))<=size*.04&&gap>=size*.07&&gap<=size*.2&&upper.y>=size*.33&&lower.y+lower.height<=size*.7
    if(pair&&(!unionTimer||clockLayout)&&evidence)evidence.colon=true
    return pair?[x]:[]
  }))
  if(separators.length&&evidence)evidence.rawColon=true
  if(separators.length>1)return null
  const whiteMinutes=hasWhiteMinuteLabel(frame,match)
  if(whiteMinutes&&!separators.length)return null
  // Each font has its own text band. A wider band for the large overlay must
  // not introduce gold icon artwork into the legacy seconds-only reading.
  let best:BuffTimeReading|null=null
  for(const [index,family] of (unionTimer?[models,BUFF_OVERLAY_DIGITS,BUFF_SMALL_DIGITS]:match.target==='potion'?[models,BUFF_OVERLAY_DIGITS,BUFF_POTION_DIGITS]:[models,BUFF_OVERLAY_DIGITS]).entries()){
    const glyphs=boxes.filter(box=>index===0 ? box.y>=h*.32 : box.y>=h*.27&&box.y+box.height>=h*.59&&box.y+box.height<=h*.74)
    if(!glyphs.length||glyphs.length>4||Math.max(...glyphs.map(b=>b.y))-Math.min(...glyphs.map(b=>b.y))>size*.13)continue
    // A filtered-out digit on the same line must not turn 45 into 4.
    if(match.target&&!separators.length){
      const centre=glyphs.reduce((sum,b)=>sum+b.y+b.height/2,0)/glyphs.length
      const row=textBoxes.filter(b=>Math.abs(b.y+b.height/2-centre)<=size*.13)
      if(row.some(box=>!glyphs.includes(box)))continue
    }
    let text='',quality=1
    for(const box of glyphs){
      const normalized=new Uint8Array(160)
      for(let y=0;y<16;y++)for(let x=0;x<10;x++)normalized[y*10+x]=mask[(box.y+Math.min(box.height-1,Math.floor((y+.5)*box.height/16)))*w+box.x+Math.min(box.width-1,Math.floor((x+.5)*box.width/10))]
      const scores=new Map<string,number>()
      for(const model of family){let error=0;for(let i=0;i<160;i++)error+=Math.abs(normalized[i]-model.mask[i]);const value=1-(error/160*.85+Math.min(1,Math.abs(box.width/box.height-model.aspect))*.15);scores.set(model.digit,Math.max(scores.get(model.digit)??0,value))}
      const ranked=[...scores].sort((a,b)=>b[1]-a[1])
      if(!ranked[0]||ranked[0][1]<.82||ranked[0][1]-(ranked[1]?.[1]??0)<.025){text='';break}
      text+=ranked[0][0];quality=Math.min(quality,ranked[0][1])
    }
    if(!text)continue
    let reading:BuffTimeReading
    if(separators.length){
      const split=glyphs.filter(b=>b.x+b.width<separators[0]).length
      if(split<1||split>2||glyphs.length-split!==2)continue
      const minutes=Number(text.slice(0,split)),seconds=Number(text.slice(split))
      if(seconds>=60)continue
      reading={seconds:minutes*60+seconds,display:`${minutes}:${String(seconds).padStart(2,'0')}`,format:'minutes-seconds',score:quality}
    }else{
      if(glyphs.length>2||Number(text)>60)continue
      reading={seconds:Number(text),display:`${Number(text)}초`,format:'seconds',score:quality}
    }
    if(whiteMinutes&&reading.seconds<=59)continue
    if(!best||reading.score>best.score)best=reading
  }
  return best
}
/** Border alignment can differ by a pixel after capture resizing. Retry
 * unreadable clocks and ambiguous small seconds with agreeing shifted reads. */
export function recognizeBuffTime(frame:PixelFrame,match:BuffTimeRegion,models:DigitModel[]):BuffTimeReading|null{
  const evidence:{colon:boolean;rawColon?:boolean}={colon:false}
  const direct=readBuffTimeAtBox(frame,match,models,95,evidence)
  if(direct&&(direct.format==='minutes-seconds'||match.size>36&&!match.target))return direct
  if(hasWhiteMinuteLabel(frame,match)&&!evidence.rawColon)return null
  const votes=new Map<string,{reading:BuffTimeReading;count:number}>()
  for(const textBand of match.size<=36||match.target?[false,true]:[false])for(const threshold of match.target?[95,105,115,125,155]:[95,125,155])for(const dy of [0,-1,1,-2,2]){
    const shifted={...match,y:match.y+dy}
    if(shifted.y<0||shifted.y+shifted.size>frame.height)continue
    const reading=readBuffTimeAtBox(frame,shifted,models,threshold,evidence,textBand)
    if(!reading)continue
    const key=`${reading.format}:${reading.seconds}`,old=votes.get(key)
    votes.set(key,{reading:old&&old.reading.score>reading.score?old.reading:reading,count:(old?.count??0)+1})
  }
  const clockEvidence=evidence.colon||[...votes.values()].some(v=>v.reading.format==='minutes-seconds')
  if(direct&&!clockEvidence&&!match.target)return direct
  // Captured seconds require agreement too: one threshold can confuse 7 with 2.
  // Full-clock evidence rules out partial glyphs such as "1 second".
  const agreed=[...votes.values()].filter(v=>v.count>=2&&(!clockEvidence||v.reading.format==='minutes-seconds')).sort((a,b)=>b.count-a.count||b.reading.score-a.reading.score)
  const selected=agreed.length===1||agreed.length>1&&agreed[0].count>agreed[1].count?agreed[0].reading:null
  // Repeated shifts of one weak potion glyph must not outvote a stronger,
  // conflicting shape. Hold this frame and wait for the next real observation.
  if(match.target==='potion'&&selected?.format==='seconds'&&[...votes.values()].some(v=>v.reading.seconds!==selected.seconds&&v.reading.score>selected.score))return null
  return selected
}
/** Compatibility entry point: a colon clock must never become an integer such as 920. */
export function recognizeBuffDigits(frame:PixelFrame,match:BuffTimeRegion,models:DigitModel[]):{number:number;score:number}|null{
  const time=recognizeBuffTime(frame,match,models)
  return time?.format==='seconds'?{number:time.seconds,score:time.score}:null
}
