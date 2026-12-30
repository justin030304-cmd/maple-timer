import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { captureArea, clipArea } from '../lib/searchFrame'
import { normalizeROI } from '../lib/roi'
import type { Monitor, ROI } from '../types'
import { advanceCountdown, emptyCountdownClock, takeCountdownAlert } from '../lib/countdown'
import type { CountdownBox, CountdownClock, CountdownReading } from '../lib/countdown'
export interface CountdownObservation { valid:boolean; expiresAt:number|null; lastReadAt:number|null; detail:string; seconds:number|null; roi:ROI|null; error?:string }
export function useCountdownDetection({stream,videoRef,monitor,onAlert}:{stream:MediaStream|null;videoRef:RefObject<HTMLVideoElement|null>;monitor?:Monitor;onAlert:(monitor:Monitor,expiresAt:number)=>void}){
  const [observation,setObservation]=useState<CountdownObservation>()
  const latest=useRef({monitor,onAlert});latest.current={monitor,onAlert}
  const session=useRef<{source:MediaStream|null;id?:string;clock:CountdownClock}>({source:null,clock:emptyCountdownClock()})
  useEffect(()=>{
    setObservation(undefined)
    if(session.current.source!==stream||session.current.id!==monitor?.id){
      session.current={source:stream,id:monitor?.id,clock:emptyCountdownClock()}
    }
    session.current.clock={...session.current.clock,valid:false,pendingEnd:null,confirmations:0}
    if(!stream||!monitor?.enabled)return
    let disposed=false,timer:ReturnType<typeof setTimeout>,timeout:ReturnType<typeof setTimeout>
    let worker:Worker|undefined,cached:CountdownBox|null=null
    let width=0,height=0,misses=0,unreadable=0
    let displayed: CountdownObservation | undefined
    const ctx=document.createElement('canvas').getContext('2d',{willReadFrequently:true})!
    const retry=(message:string)=>{
      if(disposed)return
      clearTimeout(timeout)
      worker?.terminate()
      worker=undefined
      cached=null
      session.current.clock={...session.current.clock,valid:false,pendingEnd:null,confirmations:0}
      displayed = undefined
      setObservation({valid:false,expiresAt:null,lastReadAt:null,seconds:null,roi:null,detail:message,error:message})
      timer=setTimeout(sample,1000)
    }
    const sample=()=>{
      if(disposed)return
      const video=videoRef.current
      if(!video||video.readyState<2||!video.videoWidth||!video.videoHeight){timer=setTimeout(sample,500);return}
      try{
        const capturedAt=Date.now()
        if(width!==video.videoWidth||height!==video.videoHeight){
          width=video.videoWidth;height=video.videoHeight
          cached=null;misses=0;unreadable=0
        }
        const size={width,height}
        // Try the usual HUD first, expand after a miss, then keep most idle
        // scans narrow. Once located, read only the timer and a small margin.
        const wide=misses%4===1
        const area=cached
          ? clipArea(size,cached.x-16*cached.scale,cached.y-16*cached.scale,cached.x+208*cached.scale,cached.y+54*cached.scale)
          : wide ? {x:0,y:0,width,height} : clipArea(size,width*.25,0,width*.75+210,height*.32+55)
        const frame=captureArea(ctx,video,size,area)
        const local=cached&&{...cached,x:cached.x-area.x,y:cached.y-area.y}
        const active=worker??=new Worker(new URL('../lib/countdownWorker.ts',import.meta.url),{type:'module'})
        active.onerror=()=>{if(worker===active)retry('부스터 분석기를 자동으로 다시 시작합니다.')}
        timeout=setTimeout(()=>retry('부스터 분석 지연 · 자동으로 다시 찾습니다.'),10000)
        active.onmessage=event=>{
          if(disposed||worker!==active)return
          clearTimeout(timeout)
          if(event.data.error){retry(event.data.error);return}
          if(video.videoWidth!==width||video.videoHeight!==height){timer=setTimeout(sample,0);return}
          const {reading:result,box}=event.data as {reading:CountdownReading|null;box:CountdownBox|null}
          const reading=Date.now()-capturedAt<=2000?result:null
          unreadable=box&&!reading?unreadable+1:0
          cached=box&&unreadable<5?{...box,x:box.x+area.x,y:box.y+area.y}:null
          misses=cached?0:misses+1
          const clock=advanceCountdown(session.current.clock,reading?.seconds??null,capturedAt,reading?.wholeSeconds)
          session.current.clock=clock
          const tracking=reading?.wholeSeconds?'초 단위 감소 확인 · 종료 추적 중':'소수점 초 감소 확인 · 종료 추적 중'
          const detail=clock.valid
            ? clock.confirmations>=2?tracking:'숫자 재확인 중 · 자체 타이머로 추적 중'
            : reading?'남은시간 감소를 연속 확인 중':box?'남은시간 숫자 판독 실패 · 알림 보류':'남은시간 박스를 자동으로 찾는 중'
          // Do not display a rejected suffix (e.g. 2.10 from 62.10) as the latest reading.
          const seconds=clock.pendingEnd===null?null:clock.lastSeconds
          const roi=reading&&normalizeROI({
            x:(area.x+reading.roi.x*area.width)/width,y:(area.y+reading.roi.y*area.height)/height,
            width:reading.roi.width*area.width/width,height:reading.roi.height*area.height/height,
          })
          // Alarm scheduling uses the live clock above. Skip publishing an
          // identical display when the same box or empty area is read again.
          if (!displayed || displayed.valid !== clock.valid || displayed.expiresAt !== clock.expiresAt
            || displayed.detail !== detail || displayed.seconds !== seconds || displayed.roi?.x !== roi?.x || displayed.roi?.y !== roi?.y
            || displayed.roi?.width !== roi?.width || displayed.roi?.height !== roi?.height) {
            displayed = { valid: clock.valid, expiresAt: clock.expiresAt, lastReadAt: clock.lastReadAt, seconds, roi, detail }
            setObservation(displayed)
          }
          timer=setTimeout(sample,cached||misses===1?300:1000)
        }
        active.postMessage({frame,cached:local},[frame.data.buffer])
      }catch{retry('공유 화면을 읽지 못했습니다 · 자동으로 다시 시도합니다.')}
    }
    sample()
    return()=>{disposed=true;clearTimeout(timer);clearTimeout(timeout);worker?.terminate()}
  },[stream,videoRef,monitor?.id,monitor?.enabled])

  // Only a deadline or settings change needs a new timeout. A missing frame,
  // a slow worker and the dashboard's display ticks do not restart the alarm.
  const expiresAt = observation?.valid ? observation.expiresAt : null
  const threshold = monitor?.warnBeforeSec
  useEffect(() => {
    if (!stream || !monitor?.enabled || expiresAt === null || threshold === undefined) return
    let timer: ReturnType<typeof setTimeout>
    const check = () => {
      const { clock } = session.current
      const current = latest.current.monitor
      if (!stream.active || !current?.enabled || current.warnBeforeSec !== threshold) return
      if (!clock.valid || clock.alerted || clock.expiresAt !== expiresAt) return
      const now = Date.now()
      const delay = expiresAt - threshold * 1000 - now
      if (delay > 0) {
        timer = setTimeout(check, Math.ceil(delay))
        return
      }
      if (takeCountdownAlert(clock, threshold, now)) latest.current.onAlert(current, expiresAt)
    }
    check()
    return () => clearTimeout(timer)
  }, [stream, monitor?.id, monitor?.enabled, expiresAt, threshold])
  return observation
}
