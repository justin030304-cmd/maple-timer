import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { captureArea, clipArea } from '../lib/searchFrame'
import type { Monitor, ROI } from '../types'
import { advanceBuffClock, BUFF_NAMES, clusterBuffAlerts, emptyBuffClock, verifyBuffEdges, relocateBuff, recognizeBuffTime, hasWhiteMinuteLabel, advanceBuffIdentity } from '../lib/buffs'
import type { BuffClock, BuffMatch, BuffTimeReading, BuffIdentity } from '../lib/buffs'
import { BUFF_DIGIT_MODEL } from '../lib/buffDigitModel'
import templateURL from '../assets/buff-targets.png'
export interface BuffObservation { clock:BuffClock; detail:string; score:number|null; number:number|null; candidate:BuffMatch|null; roi?:ROI; time?:BuffTimeReading|null; loading?:boolean; error?:string }

export function useBuffDetection({stream,videoRef,monitors,onAlert}:{stream:MediaStream|null;videoRef:RefObject<HTMLVideoElement|null>;monitors:Monitor[];onAlert:(monitors:Monitor[],endedId?:string)=>void}){
  const [observations,setObservations]=useState<Record<string,BuffObservation>>({})
  const latest=useRef({monitors,onAlert});latest.current={monitors,onAlert}
  const session=useRef<{source:MediaStream|null;clocks:Record<string,BuffClock>;targets:Record<string,string>;notified:Set<string>;history:{expiresAt:number;warnBeforeSec:number}[]}>({source:null,clocks:{},targets:{},notified:new Set(),history:[]})
  const key=JSON.stringify(monitors.filter(m=>m.buffTarget).map(m=>[m.id,m.buffTarget,m.enabled,m.warnBeforeSec]))
  useEffect(()=>{
    setObservations({})
    if(session.current.source!==stream)session.current={source:stream,clocks:{},targets:{},notified:new Set(),history:[]}
    const targets=latest.current.monitors.filter(m=>m.buffTarget&&m.enabled)
    if(!stream||!targets.length)return
    let disposed=false
    const timers=new Map<string,ReturnType<typeof setTimeout>>()
    const workers=new Map<string,Worker>()
    const {clocks,notified,history}=session.current
    const positions:Record<string,BuffMatch|undefined>={}
    const identities:Record<string,BuffIdentity & {firstRead?:BuffClock}>={}
    const unionEndings=new Map<string,{expiresAt:number;fadedFrames:number}>()
    const localMisses=new Map<string,number>()
    const searchMisses=new Map<string,number>()
    const resolutions=new Map<string,string>()
    const crop=document.createElement('canvas'),ctx=crop.getContext('2d',{willReadFrequently:true})!
    let requestId=0
    const pending=new Map<number,{owner:string;resolve:(matches:BuffMatch[])=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>()
    // A stalled search must not disable this monitor for the rest of a share.
    // Invalidate the failed frame and let the next sample start a fresh worker.
    const stopWorker=(owner:string,worker:Worker,message:string)=>{
      if(workers.get(owner)!==worker)return
      workers.delete(owner)
      worker.terminate()
      for(const [id,job] of pending)if(job.owner===owner){
        clearTimeout(job.timer)
        pending.delete(id)
        job.reject(new Error(message))
      }
    }
    const workerFor=(owner:string)=>{
      const active=workers.get(owner)
      if(active)return active
      const worker=new Worker(new URL('../lib/buffWorker.ts',import.meta.url),{type:'module'})
      workers.set(owner,worker)
      worker.onmessage=event=>{const job=pending.get(event.data.id);if(!job)return;pending.delete(event.data.id);clearTimeout(job.timer);if(event.data.error)job.reject(new Error(event.data.error));else job.resolve(event.data.matches)}
      worker.onerror=()=>stopWorker(owner,worker,'버프 분석기가 중단되어 다시 시도합니다.')
      return worker
    }
    const parse=(frame:ImageData,templates:ImageData,monitor:Monitor,framedOnly:boolean)=>new Promise<BuffMatch[]>((resolve,reject)=>{
      const worker=workerFor(monitor.id),id=++requestId
      pending.set(id,{owner:monitor.id,resolve,reject,timer:setTimeout(()=>{
        stopWorker(monitor.id,worker,'버프 분석 시간이 초과되어 자동으로 다시 찾습니다.')
      },15000)})
      worker.postMessage({id,frame,templates,targets:[monitor.buffTarget!],framedOnly})
    })
    // Each target samples independently: an absent Union search must not stall
    // a visible potion's fresh reads or its ten-second warning.
    const sample=async(templates:ImageData,original:Monitor)=>{
      if(disposed)return
      const next:Record<string,BuffObservation>={}
      const monitor=latest.current.monitors.find(m=>m.id===original.id)??original,source=videoRef.current
      let now=Date.now()
      let ended=false
      let waitingForFrame=false
      let retryInitialSearch=false
      let previous=clocks[monitor.id]??emptyBuffClock()
      try{
        if(!source||source.readyState<2||!source.videoWidth||!source.videoHeight){
          waitingForFrame=true
          throw new Error('버프 감시 화면을 읽을 수 없습니다.')
        }
        const resolution=source.videoWidth+'x'+source.videoHeight
        if(resolutions.get(monitor.id)!==resolution){
          resolutions.set(monitor.id,resolution)
          positions[monitor.id]=undefined
          identities[monitor.id]={candidate:null,frames:0}
          unionEndings.delete(monitor.id)
          localMisses.delete(monitor.id)
          searchMisses.delete(monitor.id)
          previous={...previous,valid:false,pendingEnd:null,lastNumber:null,lastNumberAt:null,drops:0}
          clocks[monitor.id]=previous
        }
        // Use one pixel grid for the normal quadrant, expanded search and
        // small tracking crops. No location survives a new capture size.
        const scale=Math.min(1,1920/source.videoWidth)
        const width=Math.round(source.videoWidth*scale),height=Math.round(source.videoHeight*scale)
        const size={width,height}
        const slot=positions[monitor.id]
        const attempts=searchMisses.get(monitor.id)??0
        const wide=!!slot||attempts%4===1
        const searchArea=wide?{x:0,y:0,width,height}:clipArea(size,width/2,0,width,height/2)
        let area=slot?clipArea(size,slot.x-slot.size-4,slot.y-2*slot.size-4,slot.x+2*slot.size+4,slot.y+3*slot.size+4):searchArea
        let image=captureArea(ctx,source,size,area)
        now=Date.now()
        let found=slot&&{...slot,x:slot.x-area.x,y:slot.y-area.y}
        if(found&&!verifyBuffEdges(image,templates,found))found=relocateBuff(image,templates,found)??undefined
        if(!found){
          const misses=localMisses.get(monitor.id)??0
          const checkingRemoval=(unionEndings.get(monitor.id)?.fadedFrames??0)>=2
          if(positions[monitor.id]&&identities[monitor.id]?.frames>=2&&misses<(checkingRemoval?1:2)){
            // A single frame of effects can hide a fading Union icon. Require
            // a second miss before running the full removal check, but keep
            // the retry short enough to catch a buff reapplied within 600ms.
            localMisses.set(monitor.id,misses+1)
            const held=advanceBuffClock(previous,null,now);clocks[monitor.id]=held
            setObservations(current=>({...current,[monitor.id]:{clock:held,detail:'대상 아이콘 재확인 중 · 알림 보류',score:null,number:null,candidate:null}}))
            timers.set(monitor.id,setTimeout(()=>void sample(templates,original),checkingRemoval?150:250))
            return
          }
          // Other targets may finish while this full search is in flight.
          // They must not alert using this target's now-unverified old clock.
          const held={...previous,valid:false};clocks[monitor.id]=held
          setObservations(current=>({...current,[monitor.id]:{clock:held,detail:'버프 아이콘 자동 탐색 중 · 알림 보류',score:null,number:null,candidate:null}}))
          if(slot){
            area=searchArea
            image=captureArea(ctx,source,size,area)
            now=Date.now()
          }
          // A wider quick pass handles shifted game windows. Periodically
          // retry the usual quadrant without requiring a visible tile rim.
          const dense=!wide&&attempts%8===2
          const matches=await parse(image,templates,monitor,!dense)
          if(disposed)return
          if(resolution!==source.videoWidth+'x'+source.videoHeight){
            timers.set(monitor.id,setTimeout(()=>void sample(templates,original),0))
            return
          }
          found=matches.find(match=>match.target===monitor.buffTarget)
          // Only the first blank frame needs a fast retry. Keep a confirmed
          // removal visible through the normal idle interval, including when
          // a new Union buff is applied immediately in the same slot.
          retryInitialSearch=!slot&&!found&&attempts===0
        }
        localMisses.delete(monitor.id)
        searchMisses.set(monitor.id,found?0:attempts+1)
        const position=found&&{...found,x:found.x+area.x,y:found.y+area.y}
        positions[monitor.id]=position
        const priorIdentity=identities[monitor.id]
        const identity=advanceBuffIdentity(priorIdentity??{candidate:null,frames:0},position??null)
        identities[monitor.id]=identity
        const confirmed=identity.frames>=2
        let number:number|null=null,time:BuffTimeReading|null=null,detail=found?'아이콘 확인 · 초 단위 숫자 대기':'대상 아이콘을 찾는 중'
        let whiteMinutes=false
        if(found){
          const result=recognizeBuffTime(image,found,BUFF_DIGIT_MODEL)
          if(result){time=result;number=result.seconds;detail=number>59?`아이콘 감지됨 · ${result.display} 남음 · 59초 이하에서 종료 추적`:'초 단위 감소 확인 중'}
          else if((whiteMinutes=hasWhiteMinuteLabel(image,found)))detail='분 단위 표시 확인 · 마지막 59초 대기'
          // Keep the location while the icon itself passes this frame's
          // identity check. Unreadable digits invalidate the clock, not the
          // icon; a missing/replaced icon still forces a fresh search above.
          else detail='아이콘 확인 · 시간 판독 대기 · 알림 보류'
        }
        // A full search may span a second. Save its first timestamped read
        // privately until the very next frame confirms the same icon. Never
        // publish a candidate clock or count it against an existing countdown.
        let baseline=previous
        if(!confirmed){
          if(found&&number!==null&&number<=59&&previous.pendingEnd===null){
            identities[monitor.id].firstRead=advanceBuffClock(previous,number,now)
          }
          number=null
          time=null
          if(found)detail='아이콘 후보 연속 확인 중 · 알림 보류'
        }else if(number!==null&&priorIdentity?.firstRead){
          baseline=priorIdentity.firstRead
        }
        let clock=advanceBuffClock(baseline,number,now)
        if(monitor.buffTarget==='union-wealth'){
          const ending=unionEndings.get(monitor.id)
          if(clock.valid&&clock.expiresAt!==null&&number!==null&&number<=8){
            unionEndings.set(monitor.id,{expiresAt:clock.expiresAt,fadedFrames:0})
          }else if(ending&&now<=ending.expiresAt+6000){
            // MapleStory hides the last few digits before removing the icon.
            // A verified fade followed by a complete search miss confirms the end.
            if(confirmed&&number===null&&!whiteMinutes){
              ending.fadedFrames++
              detail='유니온의 부 아이콘이 사라지는지 확인 중'
            }else if(!found){
              ended=ending.fadedFrames>=2&&now>=ending.expiresAt-1000
              if(ended)clock={...clock,valid:true,expiresAt:Math.min(now,ending.expiresAt),lastReadAt:Date.now()}
              unionEndings.delete(monitor.id)
            }else if(whiteMinutes||number!==null&&number>8){
              unionEndings.delete(monitor.id)
            }else ending.fadedFrames=0
          }else unionEndings.delete(monitor.id)
        }
        clocks[monitor.id]=clock
        if(clock.error){detail=clock.error;number=null;time=null}
        else if(ended)detail='유니온의 부 종료 확인'
        else if(clock.valid)detail='종료 시점 추적 중'
        const candidate=confirmed&&position?position:null
        const roi=candidate?{x:candidate.x/width,y:candidate.y/height,width:candidate.size/width,height:candidate.size/height}:undefined
        next[monitor.id]={clock,detail,score:found?.score??null,number,time,candidate,roi}
      }catch(error){
        ended=false
        identities[monitor.id]={candidate:null,frames:0}
        unionEndings.delete(monitor.id)
        localMisses.delete(monitor.id)
        positions[monitor.id]=undefined
        clocks[monitor.id]=advanceBuffClock(previous,null,now)
        next[monitor.id]={clock:clocks[monitor.id],detail:'분석 실패 · 알림 보류',score:null,number:null,candidate:null,error:error instanceof Error?error.message:'버프 인식 실패'}
      }
      // A confirmed region should not wait for another region's full search
      // before its fresh observation reaches the UI.
      if(disposed)return
      setObservations(current=>({...current,[monitor.id]:next[monitor.id]}))
      const alertNow=Date.now(),eligible=targets.filter(m=>{
        const c=clocks[m.id]
        if(m.buffTarget==='union-wealth'&&m.warnBeforeSec===0&&c?.lastNumber!==0&&!(m.id===monitor.id&&ended))return false
        return c?.valid&&c.expiresAt!==null&&c.lastReadAt!==null&&alertNow-c.lastReadAt<4000
      })
      const groups=clusterBuffAlerts(eligible.map(m=>({id:m.id,name:BUFF_NAMES[m.buffTarget!],expiresAt:clocks[m.id].expiresAt!,cycle:clocks[m.id].cycle,warnBeforeSec:m.warnBeforeSec})),alertNow,notified,3000,history)
      for(const group of groups)latest.current.onAlert(group.map(item=>latest.current.monitors.find(m=>m.id===item.id)!).filter(Boolean),ended?monitor.id:undefined)
      const fading=(unionEndings.get(monitor.id)?.fadedFrames??0)>0
      // Recheck a new candidate promptly so simultaneous countdowns can both
      // establish two real decreases before the first warning falls due.
      const firstMatch=identities[monitor.id]?.frames===1
      const {clock}=next[monitor.id]
      const confirming=clock.pendingEnd!==null&&!clock.valid
      let delay=positions[monitor.id]?800:2000
      if(waitingForFrame||retryInitialSearch||firstMatch)delay=250
      else if(fading)delay=200
      else if(positions[monitor.id]&&confirming)delay=400
      // Recheck the live icon at the warning deadline instead of waiting
      // up to one more 800 ms poll. This never bypasses the identity gates.
      if(clock.valid&&clock.expiresAt!==null&&monitor.warnBeforeSec>0){
        const untilWarning=clock.expiresAt-monitor.warnBeforeSec*1000-alertNow
        if(untilWarning>0)delay=Math.min(delay,Math.ceil(untilWarning))
      }
      timers.set(monitor.id,setTimeout(()=>void sample(templates,original),delay))
    }
    void(async()=>{
      try{
        for(const m of targets){
          const old=clocks[m.id]??emptyBuffClock()
          clocks[m.id]=session.current.targets[m.id]===m.buffTarget?{...old,valid:false,pendingEnd:null,lastNumber:null,lastNumberAt:null,drops:0}:{...emptyBuffClock(),cycle:old.cycle}
          session.current.targets[m.id]=m.buffTarget!
        }
        setObservations(Object.fromEntries(targets.map(m=>[m.id,{clock:emptyBuffClock(),detail:'버프 인식 모델 준비 중',score:null,number:null,candidate:null,loading:true}])))
        const img=new Image();img.src=templateURL;await img.decode()
        const canvas=document.createElement('canvas');canvas.width=img.width;canvas.height=img.height
        const context=canvas.getContext('2d')!;context.drawImage(img,0,0)
        const templates=context.getImageData(0,0,canvas.width,canvas.height)
        if(disposed)return
        await Promise.all(targets.map(m=>sample(templates,m)))
      }catch(error){if(!disposed)setObservations(Object.fromEntries(targets.map(m=>[m.id,{clock:emptyBuffClock(),detail:'버프 인식 모델을 시작하지 못했습니다',score:null,number:null,candidate:null,error:error instanceof Error?error.message:'버프 인식 초기화 실패'}])))}
    })()
    return()=>{disposed=true;for(const timer of timers.values())clearTimeout(timer);for(const worker of workers.values())worker.terminate();for(const job of pending.values()){clearTimeout(job.timer);job.resolve([])}pending.clear()}
  },[stream,videoRef,key])
  return observations
}
