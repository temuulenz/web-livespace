import assert from 'node:assert/strict';
import { once } from 'node:events';
import WebSocket from 'ws';
import { delay } from './browser.mjs';

export async function verifySensorControl({api,cli,origin,rootCookie,socket}) {
 const ids=['CF-CONTROL','CF-CONTROL-OTHER'];
 const route=id=>'/admin/devices/'+id+'/control';
 const sql=query=>JSON.parse(cli('d1','execute','livespace','--local','--command',query,'--json'))[0].results;
 const control=(id,method='GET',value)=>api(route(id),method,value);
 const command=(desired,action,key,fields={})=>({
  action,expectedGeneration:desired.generation,expectedRevision:desired.revision,idempotencyKey:key,...fields
 });
 const opened=new Set();
 const connect=token=>{
  const client=socket(token,{'X-LiveSpace-Control-Version':'1'});
  opened.add(client.ws);
  return client;
 };
 const close=async ws=>{
  if(ws.readyState===WebSocket.CLOSED)return;
  const done=once(ws,'close');
  ws.close();
  await done;
 };
 const report=async(client,policy,sequence,status,fields={})=>{
  client.ws.send(JSON.stringify({type:'sensor.control.report',controlVersion:1,generation:policy.generation,
   revision:policy.revision,commandId:policy.commandId,sequence,status,...fields}));
  return client.next();
 };
 const metrics=async()=> {
  const response=await fetch(origin+'/api/v1/admin/resources?device_id='+ids[0],{headers:{Cookie:rootCookie}});
  assert.equal(response.status,200);
  return response.json();
 };
 const real=await Promise.all(ids.map(id=>api('/admin/devices','POST',{id,cafe_id:'I',kind:'sensor'})));
 real.forEach(entry=>assert.equal(entry.res.status,201));
 const [id,otherId]=ids;
 const base=(await control(id)).data.desired;
 const otherBase=(await control(otherId)).data.desired;
 assert.notEqual(base.generation,otherBase.generation);
 assert.equal(base.revision,0);
 assert.equal((await api(route(id),'GET',undefined,false)).res.status,401);
 const unauthorized=await fetch(origin+'/api/v1'+route(id),{method:'POST',
  headers:{Cookie:rootCookie,'Content-Type':'application/json'},body:'{}'});
 assert.equal(unauthorized.status,403);
 const crossOrigin=await fetch(origin+'/api/v1'+route(id),{method:'POST',
  headers:{Cookie:rootCookie,Origin:'https://example.invalid','Content-Type':'application/json'},body:'{}'});
 assert.equal(crossOrigin.status,403);
 const oversized=await control(id,'POST',{...command(base,'START','too-big'),extra:'x'.repeat(4200)});
 assert.equal(oversized.res.status,413);

 const schedule={timeZone:'Asia/Ulaanbaatar',windows:[{days:[7],start:'22:00',end:'06:00'}]};
 const scheduleInput=command(base,'SET_SCHEDULE','week-one',{schedule});
 assert.equal((await control(id,'POST',{...scheduleInput,schedule:{...schedule,windows:[
  ...schedule.windows,{days:[1],start:'05:00',end:'07:00'}]}})).res.status,422);
 const before=await metrics();
 const raceInput=command(base,'STOP','racing-stop',{durationSeconds:60});
 const winner=await Promise.all([control(id,'POST',scheduleInput),control(id,'POST',raceInput)]);
 assert.deepEqual(winner.map(r=>r.res.status).sort(),[202,409],JSON.stringify(winner.map(r=>r.data)));
 const first=winner.find(r=>r.res.status===202).data;
 const firstInput=winner[0].res.status===202?scheduleInput:raceInput;
 assert.equal(first.command.status,'pending');
 assert.equal(first.connection,'offline');
 assert.equal(first.actual,null);
 const replay=await control(id,'POST',firstInput);
 assert.equal(replay.res.status,200);
 assert.equal(replay.data.replayed,true);
 assert.equal((await control(id,'POST',command(base,'START',firstInput.idempotencyKey))).data.error.code,'idempotency_conflict');
 const after=await metrics();
 assert.equal(sql("SELECT COUNT(*) n FROM sensor_control_revisions WHERE device_id='CF-CONTROL'")[0].n,1);
 console.log('Remote control offline race and replay D1 rows written',after.resources.rowsWritten-before.resources.rowsWritten);

 try {
  const client=connect(real[0].data.token);
  assert.equal((await client.next()).type,'sensor.ready');
  const restored=await client.next();
  assert.equal(restored.type,'sensor.control.desired');
  assert.equal(restored.revision,1);
  assert.equal(restored.commandId,first.command.commandId);
  const duplicateSocket=new WebSocket(origin.replace('http:','ws:')+'/ws/sensors',{
   headers:{Authorization:'Bearer '+real[0].data.token,'X-LiveSpace-Control-Version':'1'}});
  const [,rejected]=await once(duplicateSocket,'unexpected-response',{signal:AbortSignal.timeout(5000)});
  try {
   assert.equal(rejected.statusCode,409);
  } finally {
   rejected.resume();
   duplicateSocket.on('error',()=>{});
   duplicateSocket.terminate();
  }
  assert.equal((await control(id)).data.command.status,'pending');

  const other=connect(real[1].data.token);
  assert.equal((await other.next()).type,'sensor.ready');
  const otherDesired=await other.next();
  assert.equal(otherDesired.revision,0);
  assert.equal((await report(other,restored,1,'stored')).error.code,'stale_control_report');
  assert.equal((await control(otherId)).data.command,null);
  await close(other.ws);

  const stopped=await control(id,'POST',command(restored,'STOP','standby',{durationSeconds:300}));
  assert.equal(stopped.res.status,202,JSON.stringify(stopped.data));
  const standby=await client.next();
  assert.equal(standby.override.mode,'STANDBY');
  assert.equal(stopped.data.command.status,'pending');
  assert.equal((await report(client,restored,1,'stored')).error.code,'stale_control_report');
  assert.equal((await report(client,standby,1,'stored')).type,'sensor.control.receipt');
  assert.equal((await control(id)).data.command.status,'stored');
  const reportBefore=await metrics();
  assert.equal((await report(client,standby,2,'applied',{actualMode:'STANDBY',reason:'manual_override'})).type,
   'sensor.control.receipt');
  const reportAfter=await metrics();
  assert.equal(reportAfter.resources.rowsWritten,reportBefore.resources.rowsWritten);
  assert.equal(reportAfter.sensor.rowsWritten-reportBefore.sensor.rowsWritten,2);
  console.log('Remote control applied report DO SQL delta',JSON.stringify({
   operations:reportAfter.sensor.operations-reportBefore.sensor.operations,
   rowsRead:reportAfter.sensor.rowsRead-reportBefore.sensor.rowsRead,
   rowsWritten:reportAfter.sensor.rowsWritten-reportBefore.sensor.rowsWritten,
   d1RowsWritten:reportAfter.resources.rowsWritten-reportBefore.resources.rowsWritten
  }));
  assert.equal((await report(client,standby,2,'applied',{actualMode:'STANDBY',reason:'manual_override'})).type,
   'sensor.control.receipt');
  assert.equal((await report(client,standby,2,'observed',{actualMode:'ACTIVE',reason:'schedule'})).error.code,
   'stale_control_report');
  const applied=await control(id);
  assert.equal(applied.data.connection,'online');
  assert.equal(applied.data.actual.actualMode,'STANDBY');
  assert.equal(applied.data.command.status,'applied');
  const old=await control(id,'POST',firstInput);
  assert.equal(old.data.command.status,'superseded');

  // The v1 compact payload can be an already queued observation draining in standby.
  const compact={type:'sensor.telemetry',schemaVersion:1,deviceId:id,locationId:'I',messageId:'compact-v1',
   timestamp:new Date().toISOString(),occupancy:{},noise:{calibrated:false,rms:0.012346,dbfs:-47},device:{}};
  client.ws.send(JSON.stringify(compact));
  assert.equal((await client.next()).status,'accepted');
  client.ws.send(JSON.stringify(compact));
  assert.equal((await client.next()).status,'duplicate');
  sql(`CREATE TABLE fixture_standby_writes (id TEXT);
   CREATE TRIGGER fixture_standby_update AFTER UPDATE ON devices WHEN NEW.id='CF-CONTROL'
   BEGIN INSERT INTO fixture_standby_writes VALUES(NEW.id); END;`);
  // Allow at least one existing authorization alarm without an application frame or sample.
  await delay(31000);
  const pong=once(client.ws,'pong',{signal:AbortSignal.timeout(5000)});
  client.ws.ping('standby');
  assert.equal((await pong)[0].toString(),'standby');
  assert.equal((await control(id)).data.connection,'online');
  assert.equal(sql('SELECT COUNT(*) n FROM fixture_standby_writes')[0].n,0);
  sql('DROP TRIGGER fixture_standby_update; DROP TABLE fixture_standby_writes;');

  // Rotation invalidates the active generation and the old credentials.
  const rotated=await api('/admin/devices/'+id+'/token','POST');
  assert.equal(rotated.res.status,200);
  const changed=(await control(id)).data;
  assert.notEqual(changed.desired.generation,standby.generation);
  assert.equal(changed.desired.revision,0);
  assert.equal(changed.actual,null);
  assert.equal((await control(id,'POST',command(standby,'START','old-generation'))).data.error.code,
   'control_generation_changed');
  const disconnected=once(client.ws,'close');
  assert.equal((await report(client,standby,3,'stored')).error.code,'device_assignment_changed');
  await disconnected;
  assert.equal((await fetch(origin+'/ws/sensors',{headers:{Authorization:'Bearer '+real[0].data.token}})).status,401);
  const replacement=connect(rotated.data.token);
  await replacement.next();
  const newPolicy=await replacement.next();
  assert.equal(newPolicy.generation,changed.desired.generation);
  assert.equal((await report(replacement,standby,1,'stored')).error.code,'stale_control_report');
  const started=await control(id,'POST',command(newPolicy,'START','short-start',{durationSeconds:1}));
  assert.equal(started.res.status,202);
  const startedPolicy=await replacement.next();
  await delay(1100);
  assert.equal((await control(id)).data.command.status,'expired');
  assert.equal((await report(replacement,startedPolicy,1,'applied',{actualMode:'ACTIVE',reason:'manual_override'})).error.code,
   'expired_control_report');
  assert.equal((await report(replacement,startedPolicy,1,'observed',{actualMode:'STANDBY',reason:'schedule'})).type,
   'sensor.control.receipt');

  const resumed=await control(id,'POST',command(startedPolicy,'RESUME_SCHEDULE','resume'));
  assert.equal(resumed.res.status,202);
  const resumedPolicy=await replacement.next();
  assert.equal(resumedPolicy.override,null);
  assert.equal((await report(replacement,resumedPolicy,2,'blocked',{actualMode:'STANDBY',reason:'local_stop'})).type,
   'sensor.control.receipt');
  assert.equal((await control(id)).data.command.status,'blocked');
  await close(replacement.ws);
  const offline=(await control(id)).data;
  assert.equal(offline.connection,'offline');
  assert.equal(offline.actual,null);
  assert.equal(offline.lastReport.reason,'local_stop');
  assert.equal(offline.command.status,'blocked');

  const legacy=socket(rotated.data.token);
  opened.add(legacy.ws);
  assert.equal((await legacy.next()).type,'sensor.ready');
  assert.equal((await control(id)).data.connection,'unsupported');
  legacy.ws.send(JSON.stringify({...compact,messageId:'legacy-v1',timestamp:new Date().toISOString()}));
  assert.equal((await legacy.next()).status,'accepted');

  assert.equal((await api('/admin/devices/'+id,'DELETE')).res.status,200);
  assert.equal((await control(id)).data.connection,'offline');
  assert.equal((await control(id,'POST',command(resumedPolicy,'START','after-revoke'))).res.status,409);
  const revisionQuery="SELECT * FROM sensor_control_revisions WHERE device_id='CF-CONTROL' ORDER BY generation,revision";
  const revisions=sql(revisionQuery);
  assert.equal(revisions.length,4);
  assert.ok(revisions.every(row=>row.actor_id==='root-id'));
  assert.throws(()=>sql("DELETE FROM sensor_control_revisions WHERE device_id='CF-CONTROL'"),error=>{
   const output=[error.stdout,error.stderr].map(stream=>String(stream ?? '')).join('\n');
   assert.match(output,/\bsensor_control_revision_immutable:\s*SQLITE_CONSTRAINT\b/);
   return true;
  });
  assert.deepEqual(sql(revisionQuery),revisions);
 } finally {
  await Promise.all([...opened].map(close));
 }
}
