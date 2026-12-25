import { describe, expect, it } from 'vitest'
import { advanceCountdown, emptyCountdownClock, takeCountdownAlert } from './countdown'
import { timerRuntime } from './engine'
import type { Monitor } from '../types'
const monitor:Monitor={id:'countdown',name:'남은시간',kind:'countdown',enabled:true,roi:null,durationSec:999,warnBeforeSec:10}
function confirmed(start=12,now=0){let c=emptyCountdownClock();for(let i=0;i<3;i++)c=advanceCountdown(c,start-i*.3,now+i*300);return c}
describe('observed booster countdown',()=>{
  it('requires two real decreases and never arms from a still screenshot',()=>{
    let c=emptyCountdownClock()
    for(let n=0;n<20;n++)c=advanceCountdown(c,5,n*300)
    expect(c.valid).toBe(false);expect(takeCountdownAlert(c,10,6000)).toBe(false)
    expect(confirmed().valid).toBe(true)
  })
  it('alerts once at the configured threshold and does not repeat at expiry',()=>{
    let c=confirmed()
    expect(takeCountdownAlert(c,10,600)).toBe(false)
    for(let t=900;t<=12300;t+=300){c=advanceCountdown(c,Math.max(0,12-t/1000),t);if(t===2100)expect(takeCountdownAlert(c,10,t)).toBe(true);else expect(takeCountdownAlert(c,10,t)).toBe(false)}
  })
  it('keeps the original deadline when the tens digit disappears across multiple frames',()=>{
    let clock=confirmed(63)
    for(let t=900;t<=3300;t+=300){
      // A covered 6 makes 62.10, 61.80, ... look like a perfectly good 2.10, 1.80, ...
      clock=advanceCountdown(clock,(t<3000?3:63)-t/1000,t)
      expect(takeCountdownAlert(clock,4,t)).toBe(false)
      expect(clock.expiresAt).toBe(63000)
    }
    for(const t of [3600,3900,4200])clock=advanceCountdown(clock,63-t/1000,t)
    expect(clock).toMatchObject({cycle:1,valid:true,expiresAt:63000})
    expect(takeCountdownAlert(clock,4,58999)).toBe(false)
    expect(takeCountdownAlert(clock,4,59000)).toBe(true)
    expect(takeCountdownAlert(clock,4,59300)).toBe(false)
  })
  it('suspends a short deadline as soon as a missing tens digit reappears',()=>{
    for(const threshold of [0,4]){
      const due=(6-threshold)*1000
      let clock=advanceCountdown(confirmed(6),60+threshold+.1,due-100)
      expect(takeCountdownAlert(clock,threshold,due)).toBe(false)
      clock=advanceCountdown(clock,60+threshold-.2,due+200)
      clock=advanceCountdown(clock,60+threshold-.5,due+500)
      expect(clock).toMatchObject({valid:true,expiresAt:66000})
      expect(takeCountdownAlert(clock,threshold,due+60000)).toBe(true)
    }
  })
  it('rejects an early suffix after a pause but allows a real minute to elapse',()=>{
    let clock=advanceCountdown(confirmed(64),63.4,900)
    expect(clock.valid).toBe(false)
    for(const t of [1200,1500,1800]){
      clock=advanceCountdown(clock,4-t/1000,t)
      expect(takeCountdownAlert(clock,4,t)).toBe(false)
    }
    for(const t of [59400,59700,60000])clock=advanceCountdown(clock,64-t/1000,t)
    expect(clock.expiresAt).toBe(64000)
    expect(takeCountdownAlert(clock,4,60000)).toBe(true)
  })
  it('handles whole seconds sampled several times per second, including 62 → 61 → 60 → 59',()=>{
    let clock=emptyCountdownClock()
    for(let t=0;t<62000;t+=250){
      clock=advanceCountdown(clock,62-Math.floor(t/1000),t,true)
      if(t>=2000)expect(clock).toMatchObject({valid:true,expiresAt:62000,cycle:1})
      expect(takeCountdownAlert(clock,4,t)).toBe(t===58000)
    }
  })
  it('does not confuse a frozen integer display with a running countdown',()=>{
    let clock=emptyCountdownClock()
    for(let t=0;t<=4000;t+=250)clock=advanceCountdown(clock,Math.max(6,8-Math.floor(t/1000)),t,true)
    expect(clock.valid).toBe(false)
    expect(takeCountdownAlert(clock,4,4000)).toBe(false)
  })
  it('preserves the one-shot latch through unreadable frames and recovery',()=>{
    let c=confirmed(9);expect(takeCountdownAlert(c,10,600)).toBe(true)
    c=advanceCountdown(c,null,900)
    for(let t=1200;t<=1800;t+=300)c=advanceCountdown(c,9-t/1000,t)
    expect(c.valid).toBe(true);expect(takeCountdownAlert(c,10,1800)).toBe(false)
  })
  it('rearms only after a new countdown has consistent decreasing reads',()=>{
    let c=confirmed(9);expect(takeCountdownAlert(c,10,600)).toBe(true)
    for(let n=0;n<3;n++)c=advanceCountdown(c,15-n*.3,900+n*300)
    expect(c.cycle).toBe(2);expect(c.alerted).toBe(false)
    expect(takeCountdownAlert(c,14,2000)).toBe(true)
  })
  it('requires fresh consecutive evidence before starting, even across gaps',()=>{
    let c=advanceCountdown(emptyCountdownClock(),12,0)
    c=advanceCountdown(c,11.7,300)
    c=advanceCountdown(c,null,600)
    c=advanceCountdown(c,11.1,900)
    expect(c.valid).toBe(false)
    c=advanceCountdown(c,8,4000)
    expect(c.confirmations).toBe(0)
    expect(takeCountdownAlert(c,10,4000)).toBe(false)
  })
  it('keeps the confirmed deadline when the last six seconds before the warning are obscured',()=>{
    let c=confirmed(12)
    for(let t=900;t<=7800;t+=300)c=advanceCountdown(c,null,t)
    expect(c).toMatchObject({valid:true,expiresAt:12000,lastReadAt:600})
    expect(timerRuntime({...monitor,warnBeforeSec:4},null,7800,{expIdleSec:60,hasSource:true,countdown:{...c,detail:'자체 타이머'}})).toMatchObject({status:'running',remainingSec:4.2})
    expect(takeCountdownAlert(c,4,7999)).toBe(false)
    expect(takeCountdownAlert(c,4,8000)).toBe(true)
    for(let t=8100;t<=9300;t+=300)c=advanceCountdown(c,12-t/1000,t)
    expect(c.cycle).toBe(1)
    expect(takeCountdownAlert(c,4,9300)).toBe(false)
  })
  it('ignores a single outlier and corrects sustained drift without restarting the cycle',()=>{
    let c=advanceCountdown(confirmed(),20,900)
    expect(c).toMatchObject({valid:true,expiresAt:12000,cycle:1})
    c=advanceCountdown(c,null,1200)
    c=advanceCountdown(c,8.4,4000)
    expect(c).toMatchObject({valid:true,expiresAt:12000})
    c=advanceCountdown(c,8.1,4300)
    c=advanceCountdown(c,7.8,4600)
    expect(c).toMatchObject({valid:true,expiresAt:12400,cycle:1})
    c=advanceCountdown(c,7.55,4900)
    expect(c.expiresAt).toBe(12400)
    expect(takeCountdownAlert(c,4,8000)).toBe(false)
    expect(takeCountdownAlert(c,4,8400)).toBe(true)
  })
  it('suspends the old alarm on conflicting reads, invalid numbers or a frozen display',()=>{
    for(const bad of [NaN,Infinity,-1,1000])expect(advanceCountdown(confirmed(),bad,900).valid).toBe(false)
    const changed=advanceCountdown(advanceCountdown(confirmed(),20,900),19.7,1200)
    expect(changed.valid).toBe(false)
    expect(takeCountdownAlert(changed,10,2000)).toBe(false)
    const c=confirmed(10);expect(advanceCountdown(c,c.lastSeconds,900).valid).toBe(false)
  })
  it('drops late advance warnings and still supports a zero-second expiry alert',()=>{
    const c=confirmed(10)
    expect(takeCountdownAlert(c,4,10000)).toBe(false)
    expect(takeCountdownAlert(c,4,10250)).toBe(false)
    expect(advanceCountdown(c,null,10250).valid).toBe(false)
    expect(takeCountdownAlert(c,0,9999)).toBe(false)
    expect(takeCountdownAlert(c,0,10010)).toBe(true)
    expect(takeCountdownAlert(c,0,10020)).toBe(false)
    expect(takeCountdownAlert(confirmed(10),0,11000)).toBe(false)
  })
  it('uses automatic detection with no saved ROI and stops when the source ends',()=>{
    const c=confirmed(10),options={expIdleSec:60,hasSource:true,countdown:{...c,detail:'실제 숫자 추적'}}
    expect(timerRuntime(monitor,null,600,options).status).toBe('warning')
    expect(timerRuntime(monitor,null,600,{...options,hasSource:false}).status).toBe('waiting')
    expect(timerRuntime(monitor,null,600,{...options,countdown:{...options.countdown,valid:false}}).status).toBe('waiting')
  })
})
