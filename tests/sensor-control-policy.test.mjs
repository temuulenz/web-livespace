import test from 'node:test';
import assert from 'node:assert/strict';
import { nextPolicy, targetMode, validateControlRequest, validateReport, validateSchedule }
 from '../cloudflare/sensor-control-policy.mjs';

const timeZone = 'Asia/Ulaanbaatar';
const window = (days,start,end) => ({days,start,end});
const sunday = validateSchedule({timeZone,windows:[window([7],'22:00','06:00')]});
const clock = utc => Date.parse(utc);

test('weekly windows wrap Sunday into Monday and respect half-open edges',()=>{
 assert.equal(targetMode(sunday,null,clock('2026-12-06T13:59:59Z')),'STANDBY');
 assert.equal(targetMode(sunday,null,clock('2026-12-06T14:00:00Z')),'ACTIVE');
 assert.equal(targetMode(sunday,null,clock('2026-12-06T21:59:59Z')),'ACTIVE');
 assert.equal(targetMode(sunday,null,clock('2026-12-06T22:00:00Z')),'STANDBY');
 assert.throws(()=>validateSchedule({timeZone,windows:[...sunday.windows,window([1],'05:00','08:00')]}),/overlap/);
 const adjacent=validateSchedule({timeZone,windows:[...sunday.windows,window([1],'06:00','07:00')]});
 const stop=nextPolicy({schedule:adjacent,override:null},{action:'STOP'},clock('2026-12-06T21:00:00Z'));
 assert.equal(stop.override.expiresAt,'2026-12-06T23:00:00.000Z');
});

test('invalid windows and override inputs are rejected',()=>{
 for(const invalid of [window([7],'22:00','22:00'),window([0],'22:00','06:00'),window([7,7],'22:00','06:00'),
  window([7],'7:00','08:00'),window([7],'22:00','24:00')]){
  assert.throws(()=>validateSchedule({timeZone,windows:[invalid]}),/ISO weekdays/);
 }
 assert.throws(()=>validateSchedule({timeZone:'UTC',windows:[]}),/Asia\/Ulaanbaatar/);
 assert.throws(()=>validateSchedule({timeZone,windows:Array(15).fill(sunday.windows[0])}),/up to 14/);
 const request={action:'START',expectedGeneration:'0'.repeat(32),expectedRevision:0,idempotencyKey:'fixture'};
 for(const durationSeconds of [0,86401,0.01])assert.throws(()=>validateControlRequest({...request,durationSeconds}),/durations/);
 assert.throws(()=>validateControlRequest({...request,action:'RUN_SHELL'}),/Action/);
 assert.throws(()=>validateControlRequest({...request,action:'RESUME_SCHEDULE',durationSeconds:1}),/durations/);
});

test('default expiry, explicit duration, schedule edits, and resume are deterministic',()=>{
 const time=clock('2026-12-06T13:50:00.000Z');
 const current={schedule:sunday,override:null};
 const start=nextPolicy(current,{action:'START'},time);
 assert.equal(start.override.expiresAt,'2026-12-06T14:00:00.000Z');
 assert.equal(targetMode(start.schedule,start.override,time),'ACTIVE');
 const stop=nextPolicy(start,{action:'STOP',durationSeconds:1200},time);
 assert.equal(targetMode(stop.schedule,stop.override,time+600000),'STANDBY');
 assert.equal(targetMode(stop.schedule,stop.override,time+1200000),'ACTIVE');
 assert.deepEqual(nextPolicy(stop,{action:'SET_SCHEDULE',schedule:{timeZone,windows:[]}},time).override,stop.override);
 assert.equal(nextPolicy(stop,{action:'RESUME_SCHEDULE'},time).override,null);
 assert.equal(nextPolicy(stop,{action:'SET_SCHEDULE',schedule:sunday},time+1200000).override,null);
 const noWindows={schedule:{timeZone,windows:[]},override:null};
 assert.equal(Date.parse(nextPolicy(noWindows,{action:'START'},time).override.expiresAt)-time,86400000);
});

test('report field and scope validation excludes telemetry and device overrides',()=>{
 const report={type:'sensor.control.report',controlVersion:1,generation:'a'.repeat(32),revision:1,
  commandId:'settings-fixture',sequence:1,status:'stored'};
 assert.equal(validateReport(report).commandId,'settings-fixture');
 for(const invalid of [{deviceId:'another-device'},{messageId:'telemetry-id'},{sequence:0},{generation:'bad'},
  {actualMode:'ACTIVE'},{status:'applied'},{status:'blocked',actualMode:'ACTIVE',reason:'schedule'}]){
  assert.throws(()=>validateReport({...report,...invalid}),/control report|supported fields/);
 }
});
