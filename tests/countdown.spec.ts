import { expect, test, type Page } from '@playwright/test'

test('reads decimal seconds and locates the reference box automatically',async({page})=>{
  await page.goto('/')
  const readings=await page.evaluate(async()=>{
    const path='/src/lib/'+'countdown.ts'
    const {findCountdownBox,readCountdown}=await import(path) as typeof import('../src/lib/countdown')
    const readings=[]
    for(let n=1;n<=12;n++){
      const img=new Image();img.src=`/tests/fixtures/countdown/${String(n).padStart(2,'0')}.png`;await img.decode()
      const canvas=document.createElement('canvas');canvas.width=1920;canvas.height=1080
      const ctx=canvas.getContext('2d')!;ctx.drawImage(img,810,60)
      const frame=ctx.getImageData(0,0,1920,1080),box=findCountdownBox(frame)
      readings.push({box,reading:box?readCountdown(frame,box):null})
    }
    return readings
  })
  expect(readings.map(r=>r.reading?.seconds)).toEqual([14.36,13.38,12.38,11.37,10.38,9.38,8.36,7.4,6.41,5.37,4.38,3.36])
})

test('keeps the full tens digit from 99 through 60 and warns only at the real four-second mark',async({page})=>{
  await page.goto('/')
  const result=await page.evaluate(async()=>{
    const path='/src/lib/'+'countdown.ts'
    const {findCountdownBox,readCountdown,advanceCountdown,emptyCountdownClock,takeCountdownAlert}=await import(path) as typeof import('../src/lib/countdown')
    // The recording starts at 14s. Reuse its actual units glyphs in the
    // tens slot, 20 pixels to the left, without changing the label or dot.
    const digits=await Promise.all([5,4,3,12,11,10,9,8,7,6].map(async n=>{
      const img=new Image()
      img.src=`/tests/fixtures/countdown/${String(n).padStart(2,'0')}.png`
      await img.decode()
      return img
    }))
    const canvas=document.createElement('canvas')
    canvas.width=300;canvas.height=110
    const ctx=canvas.getContext('2d',{willReadFrequently:true})!
    const frame=()=>ctx.getImageData(0,0,300,110)
    ctx.drawImage(digits[3],0,0)
    const box=findCountdownBox(frame(),{x:0,y:0,width:1,height:1})!
    const read=(seconds:number,whole=false)=>{
      ctx.drawImage(digits[3],0,0) // fixed .36 fraction
      ctx.fillRect(120,45,whole?100:48,32)
      if(seconds>=10)ctx.drawImage(digits[Math.floor(seconds/10)],147,45,19,32,127,45,19,32)
      ctx.drawImage(digits[seconds%10],147,45,19,32,147,45,19,32)
      return readCountdown(frame(),box)
    }
    const readings=[],alerts=[]
    let clock=emptyCountdownClock()
    for(let n=99;n>=0;n--){
      const reading=read(n)
      const now=(99-n)*1000
      readings.push(reading?.seconds)
      clock=advanceCountdown(clock,reading?.seconds??null,now)
      if(takeCountdownAlert(clock,4,now+360))alerts.push(n)
    }
    const whole=[62,61,60,59].map(n=>read(n,true)?.seconds)
    read(62)
    ctx.fillRect(120,45,58,32)
    const orphanFraction=readCountdown(frame(),box)
    return {readings,alerts,whole,orphanFraction}
  })
  expect(result.readings).toEqual(Array.from({length:100},(_,i)=>(9936-i*100)/100))
  expect(result.alerts).toEqual([4])
  expect(result.whole).toEqual([62,61,60,59])
  expect(result.orphanFraction).toBeNull()
})

type Playback={spoken:string[];spokenAt:number[];reference:HTMLVideoElement}
async function installReference(page:Page,overlay=false){
  await page.addInitScript(overlay=>{
    const state=window as unknown as Playback
    state.spoken=[]
    state.spokenAt=[]
    class Utterance {text:string;onend:(()=>void)|null=null;onstart:(()=>void)|null=null;constructor(text:string){this.text=text}}
    Object.defineProperty(window,'SpeechSynthesisUtterance',{value:Utterance})
    Object.defineProperty(window,'speechSynthesis',{value:Object.assign(new EventTarget(),{getVoices:()=>[{name:'SunHi',lang:'ko-KR',voiceURI:'sunhi',localService:true}],cancel:()=>{},resume:()=>{},speak:(u:Utterance)=>{state.spoken.push(u.text);state.spokenAt.push(state.reference?.currentTime);u.onstart?.();setTimeout(()=>u.onend?.(),20)}})})
    Object.defineProperty(navigator.mediaDevices,'getDisplayMedia',{value:async()=>{
      const canvas=document.createElement('canvas');canvas.width=1920;canvas.height=1080
      const ctx=canvas.getContext('2d')!,v=document.createElement('video');state.reference=v
      v.src='/tests/fixtures/countdown/reference.webm';v.muted=true
      await v.play()
      const draw=()=>{
        ctx.fillStyle='#111';ctx.fillRect(0,0,1920,1080);ctx.drawImage(v,810,60)
        if(overlay&&v.currentTime>=4&&v.currentTime<11.5){
          ctx.fillStyle='#ffdf00';ctx.font='bold 14px sans-serif'
          ctx.fillText('+12,345,678 EXP',810+131,60+65)
        }
        if(!v.ended)requestAnimationFrame(draw)
      };draw()
      return canvas.captureStream(15)
    }})
  },overlay)
}

test('reference playback drives the real worker and produces one alert at N seconds',async({page})=>{
  await installReference(page)
  await page.goto('/')
  const row=page.locator('.monitor-item.kind-countdown')
  await row.getByRole('button',{name:'부스터',exact:true}).click()
  await row.getByLabel('미리 알림 (초)').fill('11')
  await row.getByRole('button',{name:'소리 미리 듣기',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {spoken:string[]}).spoken.length)).toBe(1)
  await page.evaluate(()=>(window as unknown as {spoken:string[]}).spoken=[])
  await page.getByRole('button',{name:'화면 공유 시작',exact:true}).click()
  await expect(row.getByText('소수점 초 감소 확인 · 종료 추적 중',{exact:true}).first()).toBeVisible({timeout:10000})
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {spoken:string[]}).spoken),{timeout:12000}).toEqual(['부스터가 11초 후 종료됩니다.'])
  await expect(row.getByText(/최근 읽은 시간: [3-6]\./)).toBeVisible({timeout:9000})
  expect(await page.evaluate(()=>(window as unknown as {spoken:string[]}).spoken)).toEqual(['부스터가 11초 후 종료됩니다.'])
  await page.getByRole('button',{name:'공유 종료',exact:true}).click()
  await expect(row.getByText('화면 공유를 시작해 주세요',{exact:true})).toBeVisible()
})

test('a yellow overlay spanning the four-second alert does not delay or repeat it',async({page})=>{
  await installReference(page,true)
  await page.goto('/')
  const row=page.locator('.monitor-item.kind-countdown')
  await row.getByRole('button',{name:'부스터',exact:true}).click()
  const threshold=row.getByLabel('미리 알림 (초)')
  await threshold.fill('2')
  await page.getByRole('button',{name:'화면 공유 시작',exact:true}).click()
  const reading=row.locator('.experience-reading')
  await expect(reading.getByText('소수점 초 감소 확인 · 종료 추적 중')).toBeVisible()
  const projected=reading.getByText(/자체 타이머로 추적 중/)
  await expect(projected).toBeVisible()
  await threshold.fill('4')
  await expect.poll(()=>page.evaluate(()=>(window as unknown as Playback).spoken),{timeout:11000,intervals:[100]}).toEqual(['부스터가 4초 후 종료됩니다.'])
  await expect(projected).toBeVisible()
  const [spokenAt]=await page.evaluate(()=>(window as unknown as Playback).spokenAt)
  // The first WebM frame reads 14.79 s. Allow for 10 fps playback and screen capture.
  expect(Math.abs(14.79-spokenAt-4)).toBeLessThan(.4)
  await expect(row.getByText(/최근 읽은 시간: [23]\./)).toBeVisible()
  expect(await page.evaluate(()=>(window as unknown as Playback).spoken)).toEqual(['부스터가 4초 후 종료됩니다.'])
  await page.getByRole('button',{name:'공유 종료',exact:true}).click()
})

test('an armed alarm can fire without any further worker results',async({page})=>{
  await installReference(page)
  await page.goto('/')
  const row=page.locator('.monitor-item.kind-countdown')
  await page.getByRole('button',{name:'화면 공유 시작',exact:true}).click()
  await expect(row.getByText('소수점 초 감소 확인 · 종료 추적 중')).toBeVisible()
  // Leave the next frame unanswered until after the default ten-second warning.
  await page.evaluate(()=>{Worker.prototype.postMessage=()=>{}})
  await expect.poll(()=>page.evaluate(()=>(window as unknown as Playback).spoken),{timeout:8000}).toEqual(['부스터가 10초 후 종료됩니다.'])
  await page.getByRole('button',{name:'공유 종료',exact:true}).click()
})

test('ending screen sharing cancels an already scheduled booster alert',async({page})=>{
  await installReference(page)
  await page.goto('/')
  const row=page.locator('.monitor-item.kind-countdown')
  await page.getByRole('button',{name:'화면 공유 시작',exact:true}).click()
  await expect(row.getByText('소수점 초 감소 확인 · 종료 추적 중')).toBeVisible()
  await page.getByRole('button',{name:'공유 종료',exact:true}).click()
  await page.waitForFunction(()=>(window as unknown as Playback).reference.currentTime>6)
  await expect(page.locator('.activity-list').getByText(/부스터가/)).toHaveCount(0)
  expect(await page.evaluate(()=>(window as unknown as Playback).spoken)).toEqual([])
})

test('shifted boxes and blank frames do not rely on the reference coordinates',async({page})=>{
  await page.goto('/')
  const result=await page.evaluate(async()=>{
    const path='/src/lib/'+'countdown.ts'
    const {findCountdownBox,readCountdown}=await import(path) as typeof import('../src/lib/countdown')
    const image=new Image();image.src='/tests/fixtures/countdown/01.png';await image.decode()
    const canvas=document.createElement('canvas');canvas.width=1920;canvas.height=1080
    const ctx=canvas.getContext('2d')!,values=[]
    for(const scale of [1,.8,1.25,1.5]){
      ctx.clearRect(0,0,1920,1080);ctx.imageSmoothingEnabled=false;ctx.drawImage(image,777,77,300*scale,110*scale)
      const frame=ctx.getImageData(0,0,1920,1080),box=findCountdownBox(frame)
      values.push({box,seconds:box?readCountdown(frame,box)?.seconds:null})
    }
    ctx.clearRect(0,0,1920,1080)
    const blank=findCountdownBox(ctx.getImageData(0,0,1920,1080))
    ctx.drawImage(image,100,500)
    const frame=ctx.getImageData(0,0,1920,1080)
    const outside=findCountdownBox(frame)
    const manual=findCountdownBox(frame,{x:100/1920,y:500/1080,width:300/1920,height:110/1080})
    return {values,blank,outside,manual:manual?readCountdown(frame,manual)?.seconds:null}
  })
  expect(result.blank).toBe(null)
  expect(result.outside).toBe(null)
  expect(result.manual).toBe(14.36)
  expect(result.values.map(v=>v.seconds)).toEqual([14.36,14.36,14.36,14.36])
})
