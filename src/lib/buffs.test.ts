import { timerRuntime } from './engine'
import type { Monitor } from '../types'
import { describe,it,expect } from 'vitest'
import { BUFF_ALERT_WINDOW_MS,advanceBuffClock,emptyBuffClock,clusterBuffAlerts,advanceBuffIdentity } from './buffs'
const item=(id:string,end=30000,cycle=1)=>({id,name:id,expiresAt:end,cycle,warnBeforeSec:10})
describe('buff seconds tracking',()=>{
 it('waits for 59 or below and two real second decrements',()=>{
  let state=advanceBuffClock(emptyBuffClock(),60,0);expect(state.valid).toBe(false)
  state=advanceBuffClock(state,59,1000);expect(state.valid).toBe(false)
  state=advanceBuffClock(state,58,2000);expect(state.valid).toBe(false)
  state=advanceBuffClock(state,57,3000);expect(state.valid).toBe(true);expect(state.expiresAt).toBe(60000)
 })
 it('never mistakes a minute number or an unchanged misread for seconds',()=>{
  let state=emptyBuffClock()
  for(let time=0;time<10000;time+=1000)state=advanceBuffClock(state,26,time)
  expect(state.valid).toBe(false)
  state=advanceBuffClock(state,25,60000);expect(state.valid).toBe(false)
 })
 it('cannot rearm a finished countdown while the last frame stays at zero',()=>{
  const sent=new Set<string>()
  let state=advanceBuffClock(emptyBuffClock(),2,0)
  state=advanceBuffClock(state,1,1000)
  state=advanceBuffClock(state,0,2000)
  expect(state.valid).toBe(true)
  const alerts=[]
  for(let now=2000;now<=18000;now+=800){
   state=advanceBuffClock(state,0,now)
   if(state.valid)alerts.push(...clusterBuffAlerts([item('potion',state.expiresAt!,state.cycle)],now,sent))
  }
  expect(alerts).toHaveLength(1)
  expect(state.cycle).toBe(1)
  expect(state.expiresAt).toBe(2000)
  expect(state.valid).toBe(false)
 })
 it('invalidates missing/stale frames and rejects speed changes without expiry alerts',()=>{
  let s=advanceBuffClock(emptyBuffClock(),30,0);s=advanceBuffClock(s,29,1000);s=advanceBuffClock(s,28,2000);expect(s.valid).toBe(true)
  expect(advanceBuffClock(s,null,3000).valid).toBe(false)
  expect(advanceBuffClock(s,20,10000).valid).toBe(false)
  expect(advanceBuffClock(s,10,3000).valid).toBe(false)
 })
 it('retains the deadline and cycle through recovery, and rearms on renewal',()=>{
  let s=advanceBuffClock(emptyBuffClock(),20,0);s=advanceBuffClock(s,19,1000);s=advanceBuffClock(s,18,2000);const cycle=s.cycle
  s=advanceBuffClock(s,null,2500);s=advanceBuffClock(s,17,3000);s=advanceBuffClock(s,16,4000);s=advanceBuffClock(s,15,5000)
  expect(s.valid).toBe(true);expect(s.cycle).toBe(cycle)
  s=advanceBuffClock(s,59,6000);s=advanceBuffClock(s,58,7000);s=advanceBuffClock(s,57,8000)
  expect(s.cycle).toBe(cycle+1)
 })
 it('resumes a confirmed deadline after a brief unreadable frame without alerting during it',()=>{
  let s=advanceBuffClock(emptyBuffClock(),12,0);s=advanceBuffClock(s,11,1000);s=advanceBuffClock(s,10,2000)
  const cycle=s.cycle,end=s.expiresAt,sent=new Set<string>()
  s=advanceBuffClock(s,null,2500)
  expect(s.valid).toBe(false)
  expect(clusterBuffAlerts(s.valid?[item('union',s.expiresAt!,s.cycle)]:[],2500,sent)).toHaveLength(0)
  s=advanceBuffClock(s,9,3000)
  expect(s.valid).toBe(true);expect(s.expiresAt).toBe(end);expect(s.cycle).toBe(cycle)
  expect(clusterBuffAlerts([item('union',s.expiresAt!,s.cycle)],3000,sent)).toHaveLength(1)
  s=advanceBuffClock(s,null,3500);s=advanceBuffClock(s,8,4000)
  expect(clusterBuffAlerts([item('union',s.expiresAt!,s.cycle)],4000,sent)).toHaveLength(0)
 })
 it('does not keep recovery alive through repeated unreadable frames or accept a different countdown',()=>{
  let s=advanceBuffClock(emptyBuffClock(),12,0);s=advanceBuffClock(s,11,1000);s=advanceBuffClock(s,10,2000)
  const confirmed=s
  expect(advanceBuffClock(confirmed,7,5500).valid).toBe(true)
  for(let now=2500;now<=7000;now+=500)s=advanceBuffClock(s,null,now)
  expect(s.valid).toBe(false);expect(s.drops).toBe(0)
  expect(advanceBuffClock(s,5,7000).valid).toBe(false)
  const gap=advanceBuffClock(confirmed,null,2500)
  const outlier=advanceBuffClock(gap,2,3000)
  expect(outlier.valid).toBe(false);expect(outlier.error).toContain('다시 확인')
  expect(advanceBuffClock(outlier,9,3500).valid).toBe(true)
  expect(advanceBuffClock(gap,59,3000).valid).toBe(false)
  expect(advanceBuffClock(advanceBuffClock(gap,543,2700),9,3000).valid).toBe(false)
 })
})
describe('buff expiry clustering',()=>{
 it('groups expiries exactly 10 seconds apart once, at the earlier warning',()=>{
  const sent=new Set<string>()
  const potion=item('potion',30000),union=item('union',40000)
  expect(clusterBuffAlerts([union,potion],19999,sent)).toHaveLength(0)
  expect(clusterBuffAlerts([union,potion],20000,sent)).toEqual([[potion,union]])
  expect(clusterBuffAlerts([union,potion],30000,sent)).toHaveLength(0)
 })
 it('keeps both warnings when the gap exceeds 10 seconds by a millisecond',()=>{
  const sent=new Set<string>(),history:{expiresAt:number;warnBeforeSec:number}[]=[]
  const potion=item('potion',30000),union=item('union',40001)
  expect(clusterBuffAlerts([potion,union],20000,sent,BUFF_ALERT_WINDOW_MS,history)).toEqual([[potion]])
  expect(clusterBuffAlerts([potion,union],30001,sent,BUFF_ALERT_WINDOW_MS,history)).toEqual([[union]])
 })
 it('respects different advance warning settings even at the same expiry',()=>{
  const sent=new Set<string>(),history:{expiresAt:number;warnBeforeSec:number}[]=[]
  const potion=item('potion'),union={...item('union'),warnBeforeSec:5}
  expect(clusterBuffAlerts([potion,union],20000,sent,BUFF_ALERT_WINDOW_MS,history)).toEqual([[potion]])
  expect(clusterBuffAlerts([potion,union],25000,sent,BUFF_ALERT_WINDOW_MS,history)).toEqual([[union]])
 })
 it('separates distant endings and avoids transitive over-grouping',()=>{
  const groups=clusterBuffAlerts([item('a',30000),item('b',38000),item('c',46000)],36000,new Set())
  expect(groups.map(g=>g.map(i=>i.id))).toEqual([['a','b'],['c']])
 })
 it('suppresses a late-recovered member near a group that already alerted',()=>{
  const sent=new Set<string>(),history:{expiresAt:number;warnBeforeSec:number}[]=[]
  expect(clusterBuffAlerts([item('potion')],20000,sent,BUFF_ALERT_WINDOW_MS,history)).toHaveLength(1)
  expect(clusterBuffAlerts([item('union',40000)],30000,sent,BUFF_ALERT_WINDOW_MS,history)).toHaveLength(0)
  expect(clusterBuffAlerts([item('potion',100000,2)],90000,sent,BUFF_ALERT_WINDOW_MS,history)).toHaveLength(1)
 })
})

describe('identified buff display before seconds tracking',()=>{
 const monitor:Monitor={id:'union',name:'유니온의 부',kind:'buff',buffTarget:'union-wealth',enabled:true,roi:null,durationSec:60,warnBeforeSec:10}
 const buff={identified:true,seconds:543,valid:false,expiresAt:null,lastReadAt:1000,detail:'아이콘 감지됨 · 9:03 남음 · 59초 이하에서 종료 추적'}
 it('shows a fresh nine-minute reading as identified without starting an alert clock',()=>{
  const runtime=timerRuntime(monitor,null,1500,{hasSource:true,expIdleSec:60,buff})
  expect(runtime.status).toBe('watching');expect(runtime.remainingSec).toBe(543)
  expect(advanceBuffClock(emptyBuffClock(),543,1000).valid).toBe(false)
 })
 it('does not preserve identification when readings are stale or sharing ends',()=>{
  expect(timerRuntime(monitor,null,6000,{hasSource:true,expIdleSec:60,buff}).status).toBe('waiting')
  expect(timerRuntime(monitor,null,1500,{hasSource:false,expIdleSec:60,buff}).status).toBe('waiting')
 })
 it('surfaces a reader failure and still uses confirmed seconds for warnings',()=>{
  expect(timerRuntime(monitor,null,1500,{hasSource:true,expIdleSec:60,buff:{...buff,error:'분석 실패'}}).status).toBe('error')
  expect(timerRuntime(monitor,null,1500,{hasSource:true,expIdleSec:60,buff:{...buff,valid:true,expiresAt:10000}}).status).toBe('warning')
 })
})

describe('stable buff identity',()=>{
 const candidate={target:'union-wealth' as const,x:100,y:30,size:44,score:.95}
 it('does not confirm an isolated matching frame and resets on absence',()=>{
  let identity=advanceBuffIdentity({candidate:null,frames:0},candidate)
  expect(identity.frames).toBe(1)
  identity=advanceBuffIdentity(identity,null)
  expect(identity.frames).toBe(0)
  expect(advanceBuffIdentity(identity,candidate).frames).toBe(1)
 })
 it('confirms identity through row reordering but resets for a different target or scale',()=>{
  const first=advanceBuffIdentity({candidate:null,frames:0},candidate)
  expect(advanceBuffIdentity(first,{...candidate,x:102,y:31}).frames).toBe(2)
  expect(advanceBuffIdentity(first,{...candidate,x:180}).frames).toBe(2)
  expect(advanceBuffIdentity(first,{...candidate,size:24}).frames).toBe(1)
  expect(advanceBuffIdentity(first,{...candidate,target:'potion'}).frames).toBe(1)
 })
})
