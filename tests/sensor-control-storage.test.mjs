import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import * as modules from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { sha } from '../cloudflare/core.mjs';
import { sensorControlRoute } from '../cloudflare/sensor-control.mjs';

const runtime = 'data:text/javascript,export class DurableObject {}';
if (modules.registerHooks) {
 modules.registerHooks({resolve(specifier, context, next) {
  return next(specifier === 'cloudflare:workers' ? runtime : specifier, context);
 }});
} else {
 modules.register('data:text/javascript,' + encodeURIComponent(
  `export function resolve(specifier,context,next){return next(specifier==='cloudflare:workers'?${JSON.stringify(runtime)}:specifier,context)}`
 ));
}
const {SensorGateway} = await import('../cloudflare/sensors.mjs');

function sqliteFixture() {
 const sql = new DatabaseSync(':memory:');
 const changes = () => sql.prepare('SELECT total_changes() n').get().n;
 let statements = 0;
 const prepare = query => ({bind: (...args) => ({
  all() {
   statements++;
   const before = changes();
   const results = sql.prepare(query).all(...args);
   return {results,meta:{rows_read:results.length,rows_written:changes()-before}};
  },
  run() {
   statements++;
   const before = changes();
   const result = sql.prepare(query).run(...args);
   return {meta:{changes:result.changes,rows_written:changes()-before}};
  }
 })});
 const batch = operations => {
  sql.exec('BEGIN');
  try {
   const results = operations.map(operation => operation.run());
   sql.exec('COMMIT');
   return results;
  } catch (error) {
   sql.exec('ROLLBACK');
   throw error;
  }
 };
 return {sql,db:{prepare,batch},counts:()=>({statements,writes:changes()}),changes};
}

function socketFixture() {
 return {
  readyState:1, frames:[], attachment:null,
  send(message) {this.frames.push(JSON.parse(message));},
  close() {this.readyState=3;},
  serializeAttachment(value) {this.attachment=structuredClone(value);},
  deserializeAttachment() {return structuredClone(this.attachment);}
 };
}

function contextFixture(name,t) {
 const storage = sqliteFixture();
 t.after(()=>storage.sql.close());
 const sockets=[];
 let alarms=0;
 const idFromName = value=>({name:value,equals(other){return other.name===value;}});
 const ctx={
  id:idFromName(name), getWebSockets:()=>sockets.filter(socket=>socket.readyState===1),
  acceptWebSocket(socket){sockets.push(socket);},
  blockConcurrencyWhile(task){return task();},
  waitUntil(work){void work;},
  storage:{
   sql:{exec(query,...args){
    const {results,meta}=storage.db.prepare(query).bind(...args).all();
    return Object.assign(results,{rowsRead:meta.rows_read,rowsWritten:meta.rows_written});
   }},
   setAlarm(){alarms++;}
  }
 };
 return {ctx,idFromName,storage,alarms:()=>alarms};
}

test('control revisions, execution and leases with real SQLite and an in-process gateway',async t=>{
 const fixture=sqliteFixture();
 t.after(()=>fixture.sql.close());
 const {sql,db}=fixture;
 const migrations=new URL('../cloudflare/migrations/',import.meta.url);
 const files=readdirSync(migrations).filter(file=>file.endsWith('.sql')).sort();
 for(const file of files.slice(0,-1)) sql.exec(readFileSync(new URL(file,migrations),'utf8'));
 const tokenA='lsd_device_a', tokenB='lsd_device_b';
 sql.exec(`INSERT INTO cafes(id,name,created_at,updated_at) VALUES('A','Fixture','2026','2026'),('B','Other café','2026','2026');
  UPDATE cafes SET lat=47.9,lng=106.9 WHERE id='A';
  INSERT INTO users(id,name,email,password_hash,role,created_at)
   VALUES('root','Root','temuulenbayarjargal@icloud.com','fixture','admin','2026');
  INSERT INTO super_admin_identity VALUES(1,'root','2026');
  INSERT INTO sessions(token_hash,user_id,created_at,expires_at,authenticated_at,user_auth_version)
   VALUES('fixture-session','root','2026','2099','2026',1);`);
 const add=sql.prepare("INSERT INTO devices(id,cafe_id,token_hash,created_at) VALUES(?,'A',?,'2026')");
 add.run('a',sha(tokenA));
 sql.exec("INSERT INTO measurements(cafe_id,device_id,ts,received_at,raw) VALUES('A','a','2026','2026','{}')");
 sql.exec(readFileSync(new URL(files.at(-1),migrations),'utf8'));
 add.run('b',sha(tokenB));
 const gps=sql.prepare("SELECT lat,lng FROM cafes WHERE id='A'").get();
 assert.deepEqual({...gps},{lat:47.9,lng:106.9});
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM measurements WHERE device_id='a'").get().n,1);
 const root={role:'admin',id:'root',is_super_admin:1,session_token_hash:'fixture-session'};
 const namespace=new Map();
 const env={DB:db,SENSORS:{
  idFromName:name=>({name}),
  get:id=>namespace.get(id.name)
 }};
 const fixtures=Object.fromEntries(['admission','device:a','device:b'].map(name=>{
  const entry=contextFixture(name,t);
  namespace.set(name,new SensorGateway(entry.ctx,env));
  return [name,entry];
 }));
 const gateway=namespace.get('device:a');
 const coordinator=namespace.get('admission');
 const standardResponse=globalThis.Response;
 const OriginalPair=globalThis.WebSocketPair;
 globalThis.Response=class extends standardResponse {
  constructor(data,init){
   if(init?.status===101)return {status:101,webSocket:init.webSocket};
   super(data,init);
  }
 };
 globalThis.WebSocketPair=class {
  constructor(){this[0]=this[1]=socketFixture();}
 };
 t.after(()=>{globalThis.Response=standardResponse;globalThis.WebSocketPair=OriginalPair;});
 const api=async(method,input,device='a',actor=root,origin='https://fixture.local')=>{
  const request=new Request('https://fixture.local/api/v1/admin/devices/'+device+'/control',{
   method,headers:{Origin:origin,'Content-Type':'application/json'},body:input&&JSON.stringify(input)
  });
  const response=await sensorControlRoute(request,env,actor,device,()=>{});
  return {status:response.status,data:await response.json()};
 };
 const open=async(token,managed=true)=>{
  const response=await gateway.fetch(new Request('https://fixture.local/ws/sensors',{headers:{
   Authorization:'Bearer '+token,Upgrade:'websocket',...(managed?{'X-LiveSpace-Control-Version':'1'}:{})
  }}));
  assert.equal(response.status,101);
  return response.webSocket;
 };
 const request=(policy,action,key,fields={})=>({
  expectedGeneration:policy.generation,expectedRevision:policy.revision,idempotencyKey:key,action,...fields
 });
 const sendReport=async(socket,desired,sequence,status,details={})=>{
  await gateway.webSocketMessage(socket,JSON.stringify({
   type:'sensor.control.report',controlVersion:1,commandId:desired.commandId,generation:desired.generation,
   revision:desired.revision,sequence,status,...details
  }));
  return socket.frames.at(-1);
 };
 const primary=(await api('GET')).data.desired;
 const secondary=(await api('GET',undefined,'b')).data.desired;
 assert.notEqual(primary.generation,secondary.generation);
 await assert.rejects(api('GET',undefined,'a',null),{status:401});
 await assert.rejects(api('GET',undefined,'a',{...root,is_super_admin:0}),{status:403});
 await assert.rejects(api('GET',undefined,'a',{...root,role:'owner'}),{status:403});
 await assert.rejects(api('POST',request(primary,'STOP','origin'),'a',root,'https://foreign.invalid'),{status:403});
 await assert.rejects(api('POST',request(primary,'START','cross-device'),'b'),{code:'control_generation_changed'});
 await assert.rejects(api('POST',request(primary,'START','bad-session'),'a',{...root,session_token_hash:'obsolete'}),
  {status:401});
 const first=request(primary,'STOP','offline-stop',{durationSeconds:600});
 const before=fixture.counts();
 const attempts=await Promise.allSettled([api('POST',first),api('POST',request(primary,'START','conflict'))]);
 assert.equal(attempts[0].value.status,202);
 assert.equal(attempts[1].reason.code,'control_revision_conflict');
 assert.equal(attempts[0].value.data.command.status,'pending');
 // A competitor that reads after the winner committed must also return a conflict.
 await assert.rejects(api('POST',request(primary,'STOP','late-competitor')),{status:409,code:'control_revision_conflict'});
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM sensor_control_revisions WHERE device_id='a'").get().n,1);
 assert.equal(fixture.counts().writes-before.writes,1);
 assert.equal((await api('POST',first)).data.replayed,true);
 assert.equal(fixture.counts().writes-before.writes,1);
 await assert.rejects(api('POST',{...first,action:'START'}),{code:'idempotency_conflict'});
 assert.throws(()=>sql.exec('UPDATE sensor_control_revisions SET action = \'START\''),/immutable/);
 assert.throws(()=>sql.exec('DELETE FROM sensor_control_revisions'),/immutable/);

 const sensor=await open(tokenA);
 assert.deepEqual(sensor.frames.map(frame=>frame.type),['sensor.ready','sensor.control.desired']);
 const desired=sensor.frames[1];
 assert.equal(desired.commandId,attempts[0].value.data.command.commandId);
 assert.equal((await api('GET')).data.command.status,'pending');
 assert.equal((await sendReport(sensor,{...desired,generation:secondary.generation},1,'stored')).error.code,'stale_control_report');
 assert.equal((await sendReport(sensor,desired,1,'stored')).type,'sensor.control.receipt');
 assert.equal((await api('GET')).data.command.status,'stored');

 const countsBeforeReport=fixture.counts();
 const doBefore=fixtures['device:a'].storage.changes();
 const admissionBefore=fixtures.admission.storage.changes();
 assert.equal((await sendReport(sensor,desired,2,'applied',{actualMode:'STANDBY',reason:'manual_override'})).type,
  'sensor.control.receipt');
 const reportUsage={d1Statements:fixture.counts().statements-countsBeforeReport.statements,
  d1LogicalWrites:fixture.counts().writes-countsBeforeReport.writes,
  gatewayLogicalWrites:fixtures['device:a'].storage.changes()-doBefore,
  admissionLogicalWrites:fixtures.admission.storage.changes()-admissionBefore};
 assert.deepEqual(reportUsage,{d1Statements:2,d1LogicalWrites:0,gatewayLogicalWrites:2,admissionLogicalWrites:0});
 assert.equal((await api('GET')).data.command.status,'applied');
 assert.equal((await sendReport(sensor,desired,2,'applied',{actualMode:'STANDBY',reason:'manual_override'})).type,
  'sensor.control.receipt');
 assert.equal((await sendReport(sensor,desired,2,'observed',{actualMode:'ACTIVE',reason:'schedule'})).error.code,
  'stale_control_report');

 const standbyBefore=fixture.counts();
 const standbyDoBefore=fixtures['device:a'].alarms();
 await gateway.alarm();
 const standbyUsage={d1Statements:fixture.counts().statements-standbyBefore.statements,
  d1LogicalWrites:fixture.counts().writes-standbyBefore.writes,
  alarmWrites:fixtures['device:a'].alarms()-standbyDoBefore};
 assert.deepEqual(standbyUsage,{d1Statements:1,d1LogicalWrites:0,alarmWrites:1});

 const start=await api('POST',request(desired,'START','quick',{durationSeconds:1}));
 const current=sensor.frames.at(-1);
 assert.equal(current.type,'sensor.control.desired');
 assert.equal(current.revision,start.data.desired.revision);
 assert.equal((await api('POST',first)).data.command.status,'superseded');
 const mocked=t.mock.method(Date,'now',()=>Date.parse(current.commandExpiresAt)+1);
 assert.equal((await api('GET')).data.command.status,'expired');
 assert.equal((await sendReport(sensor,current,3,'applied',{actualMode:'ACTIVE',reason:'manual_override'})).error.code,
  'expired_control_report');
 assert.equal((await sendReport(sensor,current,3,'observed',{actualMode:'STANDBY',reason:'schedule'})).type,
  'sensor.control.receipt');
 mocked.mock.restore();

 // Replace admission ownership while the old socket is still open.
 assert.ok(await coordinator.reserve('a','replacement-lease'));
 assert.equal((await sendReport(sensor,current,4,'observed',{actualMode:'STANDBY',reason:'schedule'})).error.code,
  'control_unauthorized');
 assert.equal(sensor.readyState,3);
 await gateway.webSocketClose(sensor,1008,'obsolete lease');
 assert.ok(coordinator.owns('a','replacement-lease'));
 const offline=(await api('GET')).data;
 assert.equal(offline.connection,'offline');
 assert.equal(offline.actual,null);
 assert.equal(offline.lastReport.reason,'schedule');

 sql.prepare("UPDATE devices SET token_hash=? WHERE id='a'").run(sha('lsd_rotated'));
 const reenrolled=(await api('GET')).data.desired;
 assert.notEqual(reenrolled.generation,primary.generation);
 assert.equal(reenrolled.revision,0);
 assert.equal((await api('GET',undefined,'b')).data.desired.revision,0);
 const legacy=await open('lsd_rotated',false);
 assert.deepEqual(legacy.frames.map(frame=>frame.type),['sensor.ready']);
 const compact={type:'sensor.telemetry',schemaVersion:1,deviceId:'a',locationId:'A',messageId:'compact',
  timestamp:new Date().toISOString(),occupancy:{},noise:{calibrated:false,rms:0.012346,dbfs:-47},device:{}};
 await gateway.webSocketMessage(legacy,JSON.stringify(compact));
 assert.equal(legacy.frames.at(-1).status,'accepted');
 await gateway.webSocketMessage(legacy,JSON.stringify(compact));
 assert.equal(legacy.frames.at(-1).status,'duplicate');
 const measurement=sql.prepare("SELECT observed_people, noise_dbfs FROM measurements WHERE message_id='compact'").get();
 assert.equal(measurement.observed_people,null);
 assert.equal(measurement.noise_dbfs,-47);
 sql.exec("UPDATE devices SET revoked_at='2026' WHERE id='a'");
 assert.equal((await api('GET')).data.connection,'offline');
 await assert.rejects(api('POST',request(reenrolled,'STOP','revoked')),{code:'device_unavailable'});

 const offlineBefore=fixture.counts();
 let currentB=(await api('POST',request(secondary,'STOP','budget-stop'),'b')).data.desired;
 const offlineUsage={d1Statements:fixture.counts().statements-offlineBefore.statements,
  d1LogicalWrites:fixture.counts().writes-offlineBefore.writes};
 assert.deepEqual(offlineUsage,{d1Statements:6,d1LogicalWrites:1});
 for(let index=1;index<10;index++){
  currentB=(await api('POST',request(currentB,'RESUME_SCHEDULE','limited-'+index),'b')).data.desired;
 }
 await assert.rejects(api('POST',request(currentB,'STOP','limited-next'),'b'),{status:429});
 sql.exec("UPDATE devices SET cafe_id='B' WHERE id='b'");
 const moved=(await api('GET',undefined,'b')).data.desired;
 assert.notEqual(moved.generation,currentB.generation);
 assert.equal(moved.locationId,'B');
 assert.equal(moved.revision,0);
 sql.exec("UPDATE devices SET enabled=0 WHERE id='b'");
 const disabled=(await api('GET',undefined,'b')).data.desired;
 assert.notEqual(disabled.generation,moved.generation);
 sql.exec("UPDATE devices SET enabled=1 WHERE id='b'");
 assert.notEqual((await api('GET',undefined,'b')).data.desired.generation,disabled.generation);

 console.log('In-process SQLite resource sample',JSON.stringify({offlineCommand:offlineUsage,report:reportUsage,standbyAlarm:standbyUsage}));
});
