import { measuredSql,setMeasuredAlarm } from './resources.mjs';
import {notifyCafe} from './browser-rooms.mjs';
import { commitTelemetry, readSensorReceipt, SENSOR_AUTH, sensorAuthValues } from './telemetry-storage.mjs';
import { DurableObject } from 'cloudflare:workers';
import { controllable, latestSocketControl } from './sensor-control.mjs';
import { targetMode, validateReport } from './sensor-control-policy.mjs';
import { validateTelemetry, SENSOR_ID } from '../server/lib/telemetry-schema.mjs';
import { hashPassword, verifyPassword, APIError, fail, error, deviceAuth, source, first, run, sha, now, isQuotaError } from './core.mjs';

const MAX_PAYLOAD_BYTES=16384;
const MAX_MESSAGES_PER_MINUTE=120;
const utf8=new TextEncoder();
const CONTROL_HEADER='x-livespace-control-version';
const MAX_CONTROL_REPORT_BYTES=2048;
const send=(ws,frame)=>{if(ws.readyState===1)ws.send(JSON.stringify(frame));};

// One coordinator per registered device. D1 remains the only credential/history store.
export class SensorGateway extends DurableObject {
 constructor(ctx,env) { super(ctx,env); this.ctx=ctx;this.env=env;this.sqlMetrics={};this.sql=measuredSql(ctx.storage.sql,this.sqlMetrics); this.tail=Promise.resolve();this.pendingMessages=0; this.sql.exec("CREATE TABLE IF NOT EXISTS rate_window(id INTEGER PRIMARY KEY CHECK(id=1),started INTEGER NOT NULL,count INTEGER NOT NULL)"); }
 stats(){return {...this.sqlMetrics,connections:this.ctx.getWebSockets().length};}
 async passwordHash(password) {
  if(typeof password!=='string' || password.length<8 || password.length>200)throw new Error('Invalid password');
  return hashPassword(password);
 }
 async passwordVerify(password,stored) {
  if(typeof password!=='string' || password.length>200)return false;
  return verifyPassword(password,stored);
 }
 async reserve(device,connection,renewing=false) {
  const sql=this.sql,t=Date.now();
  if(!this.admissionsReady){
   sql.exec('CREATE TABLE IF NOT EXISTS admissions(device TEXT PRIMARY KEY,connection TEXT NOT NULL,expires INTEGER NOT NULL)');
   this.admissionsReady=true;
  }
  sql.exec('DELETE FROM admissions WHERE expires<=?',t);
  const current=[...sql.exec('SELECT connection FROM admissions WHERE device=?',device)][0];
  if(renewing && current && current.connection!==connection)return false;
  if(!current && [...sql.exec('SELECT COUNT(*) n FROM admissions')][0].n>=500)return false;
  sql.exec('INSERT INTO admissions(device,connection,expires) VALUES(?,?,?) ON CONFLICT(device) DO UPDATE SET connection=excluded.connection,expires=excluded.expires',device,connection,t+90000);return true;
 }
 owns(device,connection) {
  const [match]=this.sql.exec('SELECT 1 FROM admissions WHERE device=? AND connection=? AND expires>?',device,connection,Date.now());
  return !!match;
 }
 async release(device,connection) {this.sql.exec('DELETE FROM admissions WHERE device=? AND connection=?',device,connection);}
 notify(cafe) {this.ctx.waitUntil(Promise.resolve().then(()=>notifyCafe(this.env,cafe)).catch(()=>{}));}
 coordinator() {return this.env.SENSORS.get(this.env.SENSORS.idFromName('admission'));}
 async fetch(req) {
  return this.ctx.blockConcurrencyWhile(()=>this.open(req));
 }
 serialize(task) {
  const next=this.tail.then(task);
  this.tail=next.catch(()=>{});
  return next;
 }
 reportRow(generation) {
  if(!this.controlTableReady){
   this.sql.exec('CREATE TABLE IF NOT EXISTS control_report (id INTEGER PRIMARY KEY CHECK(id=1),generation TEXT NOT NULL,value TEXT NOT NULL)');
   this.controlTableReady=true;
  }
  const [row]=this.sql.exec('SELECT value FROM control_report WHERE id=1 AND generation=?',generation);
  return row ? JSON.parse(row.value) : null;
 }
 offerControl(ws,a,desired) {
  send(ws,{type:'sensor.control.desired',controlVersion:1,...desired,serverTime:now()});
  a.offeredRevision=desired.revision;
  a.offeredCommand=desired.commandId;
  ws.serializeAttachment(a);
 }
 controlStatus(device,generation,cafe,push) {
  return this.serialize(async()=>{
   if(!this.ctx.id.equals(this.env.SENSORS.idFromName('device:'+device))) throw new Error('Wrong device gateway');
   const ws=cafe && this.ctx.getWebSockets().find(socket=>socket.readyState===1);
   const a=ws ? ws.deserializeAttachment() : null;
   let desired, connection='offline';
   if(a?.id===device && a.cafe===cafe) {
    if(!a.controlVersion) connection='unsupported';
    else if(a.generation===generation) {
     const owns=await this.coordinator().owns(a.id,a.connection);
     if(push && owns)desired=await latestSocketControl(this.env.DB,a);
     if(owns && ws.readyState===1 && (!push || desired)){
      connection='online';
      if(desired && desired.revision!==a.offeredRevision) this.offerControl(ws,a,desired);
     }
    }
   }
   const saved=this.reportRow(generation);
   return {connection,desired,actual:connection==='online'?a.actual??null:null,
    lastReport:saved?.lastReport??null,execution:saved?.execution??null};
  });
 }
 authorizesControl(d,a) {
  return d && controllable(d) && d.id===a.id && d.cafe_id===a.cafe && d.token_hash===a.hash &&
   d.control_generation===a.generation;
 }
 async receiveControl(ws,a,d,input,message) {
  if(!a.controlVersion || !this.authorizesControl(d,a))fail(403,'control_unauthorized','Control session is not authorized');
  if(message.length>MAX_CONTROL_REPORT_BYTES || utf8.encode(message).length>MAX_CONTROL_REPORT_BYTES)
   fail(413,'invalid_control_report','Control report too large');
  const report=validateReport(input);
  if(report.generation!==a.generation || report.revision!==a.offeredRevision || report.commandId!==a.offeredCommand)
   fail(409,'stale_control_report','Report does not match the offered policy');
  const fingerprint=sha(JSON.stringify(report));
  const repeat=report.sequence===a.reportSequence && fingerprint===a.reportFingerprint;
  if(report.sequence<=a.reportSequence && !repeat)fail(409,'stale_control_report','Report sequence must increase');
  if(!await this.coordinator().owns(a.id,a.connection))
   fail(403,'control_unauthorized','Control lease is no longer current');
  const desired=await latestSocketControl(this.env.DB,a);
  if(!desired || ws.readyState!==1)fail(403,'control_unauthorized','Control session is not authorized');
  if(report.revision!==desired.revision || report.commandId!==desired.commandId)
   fail(409,'stale_control_report','Report does not match current policy');
  if(repeat){
   this.controlReceipt(ws,report);
   return;
  }
  const clock=Date.now();
  if(report.status==='applied' || report.status==='blocked'){
   if(!desired.revision || (desired.commandExpiresAt && Date.parse(desired.commandExpiresAt)<=clock))
    fail(409,'expired_control_report','Report current mode using observed');
   if(report.status==='applied' && report.actualMode!==targetMode(desired.schedule,desired.override,clock))
    fail(409,'control_mode_mismatch','Applied mode must match current policy');
  }

  const saved=this.reportRow(a.generation) ?? {execution:null,lastReport:null};
  const details={generation:report.generation,revision:report.revision,commandId:report.commandId,
   status:report.status,...(report.status==='stored'?{}:{actualMode:report.actualMode,reason:report.reason})};
  const receivedAt=new Date(clock).toISOString();
  const evidence={...details,receivedAt};
  const same=(left,right)=>left && Object.keys(right).every(key=>left[key]===right[key]) &&
   Object.keys(left).length===Object.keys(right).length+1;
  let changed=false;
  if(report.status!=='observed' &&
    !(report.status==='stored' && saved.execution?.revision===report.revision &&
      ['applied','blocked'].includes(saved.execution.status)) && !same(saved.execution,details)){
   saved.execution=evidence;
   changed=true;
  }
  if(report.status!=='stored'){
   a.actual=evidence;
   if(!same(saved.lastReport,details)){
    saved.lastReport=evidence;
    changed=true;
   }
  }
  if(changed)this.sql.exec(`INSERT INTO control_report(id,generation,value) VALUES(1,?,?)
   ON CONFLICT(id) DO UPDATE SET generation=excluded.generation,value=excluded.value`,a.generation,JSON.stringify(saved));
  a.reportSequence=report.sequence;
  a.reportFingerprint=fingerprint;
  this.controlReceipt(ws,report);
 }
 controlReceipt(ws,report) {
  send(ws,{type:'sensor.control.receipt',controlVersion:1,generation:report.generation,
   revision:report.revision,commandId:report.commandId,sequence:report.sequence});
 }
 async open(req) {
  let attachment, socket;
  try {
   if(this.quotaUntil>Date.now())throw new Error('D1 daily read limit exceeded');
   const d=await deviceAuth(this.env.DB,req.headers.get('authorization'));
   if(!this.ctx.id.equals(this.env.SENSORS.idFromName('device:'+d.id))) fail(401,'device_assignment_changed','Device authorization changed');
   const requested=req.headers.get(CONTROL_HEADER);
   if(requested!==null && requested!=='1') fail(400,'unsupported_control_version','Unsupported control version');
   if(requested && !controllable(d)) fail(403,'control_unauthorized','Control requires a real device');
   if(req.headers.get('upgrade')?.toLowerCase()!=='websocket')fail(426,'upgrade_required','WebSocket required');
   if(this.ctx.getWebSockets().some(ws=>ws.readyState===1))fail(409,'already_connected','Device already connected');
   const connection=crypto.randomUUID();
   if(!await this.coordinator().reserve(d.id,connection))fail(503,'capacity_reached','Connection capacity reached');
   attachment={connection,id:d.id,cafe:d.cafe_id,hash:d.token_hash,source:source(d),errors:0};
   let desired;
   if(requested){
    Object.assign(attachment,{controlVersion:1,generation:d.control_generation,reportSequence:0});
    desired=await latestSocketControl(this.env.DB,attachment);
    if(!desired)fail(401,'device_assignment_changed','Device authorization changed');
   }
   await setMeasuredAlarm(this.ctx,this.sqlMetrics,Date.now()+30000);
   const args=[attachment.id,...sensorAuthValues(attachment)];
   const updated=await run(this.env.DB,`UPDATE devices SET connection_status='online'
    WHERE id=? AND ${SENSOR_AUTH} AND connection_status!='online'`,...args);
   if(!updated.meta.changes && !await first(this.env.DB,`SELECT id FROM devices WHERE id=? AND ${SENSOR_AUTH}`,...args))
    fail(401,'device_assignment_changed','Device authorization changed');
   const pair=new WebSocketPair();
   socket=pair[1];
   this.ctx.acceptWebSocket(socket);
   socket.serializeAttachment(attachment);
   send(socket,{type:'sensor.ready',schemaVersion:1,deviceId:attachment.id,locationId:attachment.cafe,dataSource:attachment.source,maxPayloadBytes:MAX_PAYLOAD_BYTES});
   if(desired)this.offerControl(socket,attachment,desired);
   this.notify(attachment.cafe);
   return new Response(null,{status:101,webSocket:pair[0]});
  } catch(e){
   if(socket?.readyState===1)socket.close(1011,'Connection failed');
   if(attachment)await this.coordinator().release(attachment.id,attachment.connection).catch(()=>{});
   return error(e);
  }
 }
 async webSocketMessage(ws,message) {
  if(ws.readyState!==1)return;
  const oversized=typeof message==='string'
   ? message.length>MAX_PAYLOAD_BYTES || utf8.encode(message).length>MAX_PAYLOAD_BYTES
   : message.byteLength>MAX_PAYLOAD_BYTES;
  if(oversized){
   ws.close(1009,'Message too large');
   return;
  }
  // Reject before retaining excess work from a stalled async device connection.
  if(this.pendingMessages>=MAX_MESSAGES_PER_MINUTE){
   send(ws,{type:'sensor.error',error:{code:'rate_limited',message:'Too many messages'}});
   ws.close(1008,'Policy violation');
   return;
  }
  this.pendingMessages++;
  const task=this.serialize(()=>{if(ws.readyState===1)return this.receive(ws,message);});
  try {await task;} finally {this.pendingMessages--;}
 }
 async receive(ws,message) {
  let a=ws.deserializeAttachment(),messageId,isControl=false;
  try {
   if(this.quotaUntil>Date.now())throw new Error('D1 daily read limit exceeded');
   const d=await first(this.env.DB,'SELECT * FROM devices WHERE id=? AND enabled=1 AND revoked_at IS NULL',a.id);
   if(!d || d.token_hash!==a.hash || d.cafe_id!==a.cafe || source(d)!==a.source)fail(401,'device_assignment_changed','Device authorization changed');
   const clock=Date.now();
   const [rate]=this.sql.exec('INSERT INTO rate_window(id,started,count) VALUES(1,?,1) ON CONFLICT(id) DO UPDATE SET started=CASE WHEN started<=?-60000 THEN ? ELSE started END,count=CASE WHEN started<=?-60000 THEN 1 ELSE count+1 END RETURNING count',clock,clock,clock,clock);
   if(rate.count>MAX_MESSAGES_PER_MINUTE)fail(429,'rate_limited','Too many messages');
   if(typeof message!=='string')fail(415,'json_only','JSON text required');
   let input;try{input=JSON.parse(message);}catch{fail(400,'invalid_json','Malformed JSON');}
   if(input?.type==='sensor.control.report'){
    isControl=true;
    await this.receiveControl(ws,a,d,input,message);
    return;
   }
   if(typeof input?.messageId==='string' && SENSOR_ID.test(input.messageId))messageId=input.messageId;
   const {value,errors}=validateTelemetry(input,Date.now(),{checkAge:false});
   if(errors.length)fail(422,'validation_failed','Invalid telemetry',errors);
   if(value.deviceId!==d.id || value.locationId!==d.cafe_id)fail(403,'unauthorized_location','Device and location must match the server assignment');
   if(value.dataSource==='simulated' && a.source!=='simulated')fail(403,'simulation_not_allowed','Simulator requires test registration');
   value.dataSource=a.source;
   const hash=sha(JSON.stringify(value));let saved=await readSensorReceipt(this.env.DB,a,value.messageId);
   if(saved && !saved.authorized)fail(401,'device_assignment_changed','Device authorization changed');
   if(saved && saved.payload_hash!==hash)fail(409,'message_id_conflict','Message ID was already used for different telemetry');
   if(!saved) {
    const age=validateTelemetry(input).errors;if(age.length)fail(422,'validation_failed','Invalid telemetry',age);
    const t=now(),v=value;
    // D1 batch is an atomic transaction. Conditional authorization guards a rotation
    // or reassignment racing the async validation/query steps. Receipt inserted last.
    const committed=await commitTelemetry(this.env.DB,d,a,v,t,hash);
    if(!committed.at(-1).meta.changes)fail(401,'device_assignment_changed','Device authorization changed');
    saved={accepted_at:t};
    send(ws,{type:'sensor.ack',messageId:v.messageId,status:'accepted',serverTimestamp:saved.accepted_at});
    this.notify(d.cafe_id);
   } else send(ws,{type:'sensor.ack',messageId:value.messageId,status:'duplicate',serverTimestamp:saved.accepted_at});
  }catch(e) {
   if(ws.readyState!==1)return;
   if(isQuotaError(e)){this.quotaUntil=Date.now()+900000;ws.send(JSON.stringify({type:'sensor.error',...(messageId?{messageId}:{}),error:{code:'storage_failed',message:'Temporary storage interruption; retain queued telemetry and retry later'}}));ws.close(1013,'Storage unavailable; retry after 900 seconds');return;}
   const known=e instanceof APIError;
   if(isControl){
    send(ws,{type:'sensor.control.error',controlVersion:1,error:{
     code:known?e.code:'storage_failed',message:known?e.message:'Unable to record control report'}});
    if(e.status===401 || e.status===403 || ++a.errors>=5)ws.close(1008,'Policy violation');
    return;
   }
   ws.send(JSON.stringify({type:'sensor.error',...(messageId?{messageId}:{}),error:{code:known?e.code:'storage_failed',message:known?e.message:'Unable to persist telemetry',...(known&&e.details?{details:e.details}:{})}}));
   if([401,403,429].includes(e.status) || ++a.errors>=5)ws.close(1008,'Policy violation');
  }finally {if(ws.readyState===1)ws.serializeAttachment(a);}
 }
 async alarm() {
  try {
  if(this.quotaUntil>Date.now())return;
  for(const ws of this.ctx.getWebSockets()) {
   if(ws.readyState!==1)continue;
   const a=ws.deserializeAttachment(),d=await first(this.env.DB,'SELECT * FROM devices WHERE id=?',a.id);
   if(ws.readyState!==1)continue;
   if(!d || !d.enabled || d.revoked_at || d.token_hash!==a.hash || d.cafe_id!==a.cafe || source(d)!==a.source || (a.controlVersion && !this.authorizesControl(d,a))) {
    send(ws,{type:'sensor.error',error:{code:'device_assignment_changed',message:'Device authorization changed'}});
    ws.close(1008,'Authorization changed');
    continue;
   }
   if(!await this.coordinator().reserve(a.id,a.connection,true)){
    if(ws.readyState===1)ws.close(1013,'Connection capacity reached');
   }else if(ws.readyState!==1)await this.coordinator().release(a.id,a.connection);
  }
  }catch(e){if(isQuotaError(e))this.quotaUntil=Date.now()+900000;else throw e;}finally{if(this.ctx.getWebSockets().length)await setMeasuredAlarm(this.ctx,this.sqlMetrics,Math.max(Date.now()+30000,this.quotaUntil || 0));}
 }
 async webSocketClose(ws,code,reason) {
  const a=ws.deserializeAttachment();
  if(a){
   await this.coordinator().release(a.id,a.connection).catch(()=>{});
   if(!this.ctx.getWebSockets().some(other=>other!==ws && other.readyState===1)){
    await run(this.env.DB,`UPDATE devices SET connection_status='offline'
     WHERE id=? AND ${SENSOR_AUTH} AND connection_status!='offline'`,a.id,...sensorAuthValues(a));
   }
   this.notify(a.cafe);
  }
  try{ws.close(code===1006?1001:code,reason);}catch{}
 }
 async webSocketError(ws){await this.webSocketClose(ws,1011,'Connection error',false);}
}
