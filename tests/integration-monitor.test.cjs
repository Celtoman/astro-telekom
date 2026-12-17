const test = require('node:test');
const assert = require('node:assert/strict');
const { connectionState, nextProbe, usageSummary, validSettings, defaults, advanceMethod } = require('../apps/api/dist/integration-policy.js');

test('DaData reserve warnings distinguish money, daily allowance, forecast and missing readings',()=>{
  const now=Date.parse('2026-12-17T09:00:00Z');
  const row=(balance,used,remaining,h=0)=>({at:new Date(now-h*3600000),balance,used,remaining});
  const summary=(...rows)=>usageSummary(rows,now,defaults);
  const low=summary(row(96.2,3146,6895));
  assert.equal(low.level,'critical');
  assert.equal(low.notice.title,'Низкий баланс DaData');
  assert.match(low.notice.detail,/96,20 ₽.*100 ₽/);
  assert.equal(summary(row(100,0,500)).level,'critical');
  assert.equal(summary(row(101,0,500)).level,'low');
  assert.equal(summary(row(0,0,500)).notice.title,'Баланс DaData исчерпан');
  assert.equal(summary(row(900,95,5)).notice.title,'Мало подсказок DaData');
  assert.match(summary(row(900,95,5)).notice.detail,/95.*%/);
  assert.equal(summary(row(900,100,0)).notice.title,'Лимит подсказок DaData исчерпан');
  assert.equal(summary(row(900,60,40),row(900,5,95,1)).notice.reason,'speed');
  assert.equal(summary().notice,null);
  assert.equal(summary(row(900,2,98)).notice,null);
  assert.equal(summary(row(null,2,98)).notice,null);
  assert.equal(summary(row(100,null,null)).notice.reason,'money');
  // Three complete Moscow days plus the current half-day.
  const history=Array.from({length:85},(_,h)=>row(600+h*10,1,100,h));
  assert.equal(summary(...history.slice(0,73)).notice,null);
  assert.equal(summary(...history).notice.reason,'reserve');
});

test('one connection per hour, real success suppresses probes and only a real operation confirms API', () => {
  const hour=3600000, now=10*hour;
  assert.equal(nextProbe(now-hour+1,0),now+1);
  assert.equal(nextProbe(now-2*hour,now-1),now+hour-1);
  const once=connectionState(null,false);
  assert.equal(once.level,'warning');
  const twice=connectionState(once,false);
  assert.equal(twice.level,'critical');
  assert.equal(connectionState(twice,true).level,'restored');
  assert.equal(connectionState(null,true).level,'connected');
  assert.equal(connectionState(twice,true,true).level,'ok');
});
test('a session contributes only once and a successful operation resets the direction',()=>{
  let s=null;
  for(const [i,key] of ['a','b','a','c'].entries()){
    s=advanceMethod(s,key,false,1000000+i);
    assert.equal(s.level,i===3?'critical':'warning');
  }
  assert.equal(advanceMethod(s,'b',false,1400010).level,'critical');
  s=advanceMethod(s,'x',true,1000010);
  assert.equal(s.level,'ok');
  assert.equal(advanceMethod(s,'b',false,1400010).level,'warning');
});
test('contract failures must match across three consecutive distinct profiles',()=>{
  let state=null;
  for(const [i,error] of ['HTTP_502','HTTP_503','timeout','timeout','timeout'].entries()){
    state=advanceMethod(state,'profile'+i,false,1000000+i,false,error);
    assert.equal(state.level,i===4?'critical':'warning');
  }
});
test('usage ignores top-ups and incomplete days, preserves zero and validates all threshold levels',()=>{
  const now=Date.parse('2026-12-17T09:00:00Z');
  const sample=(days,balance)=>({at:new Date(now-days*86400000),balance,used:100,remaining:900});
  assert.equal(usageSummary([sample(0,0)],now,defaults).balance,0);
  assert.equal(usageSummary([sample(0,0)],now,defaults).days,null);
  assert.equal(usageSummary([],now,defaults).balance,null);
  const data=Array.from({length:109},(_,i)=>sample((108-i)/24,1000-i+(i>30?100:0)));
  const summary=usageSummary(data,now,defaults);
  assert.ok(summary.days>=41 && summary.days<=43);
  assert.equal(summary.used,100);
  assert.ok(validSettings(defaults));
  for (const change of [{money:[200,200,100]},{usage:[95,90,80]},{nightEnd:'23:00'},{nightStart:'24:00'},{unknown:true}]) {
    assert.equal(validSettings({...defaults,...change}),false);
  }
});

const {advanceStatistics, groupIncidents, applyPreference}=require('../apps/api/dist/integration-policy.js');
test('hourly polls have a separate streak, fail immediately on access denial and reset on success',()=>{
  let state=null;
  for(let i=1;i<=3;i++){
    state=advanceStatistics(state,false,i*3600000);
    assert.deepEqual([state.failures,state.level],[i,i<3?'stale':'warning']);
  }
  state=advanceStatistics(state,true,14400000);
  assert.equal(state.failures,0);
  assert.equal(advanceStatistics(state,false,18000000).level,'stale');
  assert.equal(advanceStatistics(state,false,18000000,true).level,'critical');
});
test('combine only confirmed common causes, including partial recovery',()=>{
  const rows=['statistics','balance','telegram'].map((direction,i)=>({direction,level:'critical',id:String(i),openedAt:new Date(i),closedAt:null}));
  assert.equal(groupIncidents(rows,{}).length,3);
  const proof={statistics:'dadata-access',balance:'dadata-access',telegram:'dadata-access'};
  const alerts=groupIncidents(rows,proof);
  assert.equal(alerts.length,2);
  assert.equal(alerts[0].directions.length,2);
  assert.equal(groupIncidents(rows.slice(1),proof)[0].directions.length,1);
});
test('saving a preference preserves unrelated changes and rejects mixed patches',()=>{
  const current={...defaults,night:false};
  assert.deepEqual(applyPreference(current,{first:30}),{...current,first:30});
  assert.equal(applyPreference(current,{night:true,first:30}),null);
  assert.equal(applyPreference(current,{sounds:{blocked:true,duplicate:true}}),null);
  assert.equal(applyPreference(current,{sounds:{blocked:true}}).sounds.report,true);
  assert.equal(applyPreference(current,{nightStart:'21:00',nightEnd:'09:00'}).nightStart,'21:00');
});
