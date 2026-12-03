import { createWindowLimiter } from '../shared/rate-limit.mjs';
import { createQuotaAdmission, meterReads } from './quota-admission.mjs';
import { createLoginVerifier } from '../server/services/login-security.mjs';
import {enforceMediaMaintenance} from './r2-media.mjs';
import {promotionsRoute} from './promotions.mjs';
import {databaseReady,readinessPayload} from '../shared/readiness.mjs';
import {authorizedBatch} from '../shared/business/write-authorization.mjs';
import {reviewsRoute} from './reviews.mjs';
import {templatesRoute} from './templates.mjs';
import {inventoryRoute} from './inventory.mjs';
import {mediaAdminRoute} from './media-admin.mjs';
import {historicalCafeMediaRoute} from './historical-cafe-media.mjs';
import {cafeMediaRoute} from './cafe-media.mjs';
import { menuRoute } from './menu.mjs';
import { resourceSnapshot } from './resources.mjs';
import { validateAnalyticsBatch } from '../js/services/analytics-schema.js';
import { readAnalytics } from './analytics.mjs';
import { analyticsCsv, analyticsCsvHeaders, analyticsItemChecks, checkAnalyticsItems } from '../shared/business/analytics.mjs';
export { AnalyticsAggregator } from './analytics.mjs';
import { notifyCafe } from './browser-rooms.mjs';
export { BrowserRoom } from './browser-rooms.mjs';
import { PublicProfileCache } from './public-cache.mjs';
import { createUserAccess, SUPER_ADMIN_SELECT } from '../server/services/user-access.mjs';
import { createCafeOwnership } from '../server/services/cafe-ownership.mjs';
import { DurableObject } from 'cloudflare:workers';
import { ingest } from './ingest.mjs';
import { partner } from './partner.mjs';
import { resolveVisualizationLayout, ruleBasedProvider, VISUALIZATION_BODY_LIMIT } from '../server/services/visualization.mjs';
import { all, first, run, batch, json, error, fail, body, credentials, hashPassword, verifyPassword, publicUser, guard, session, isQuotaError, startSession, now, id, token, sha, parse, rateLimited, deviceAuth } from './core.mjs';
import { cafeView as rawCafeView, cafeCatalogue, ownerCatalogue, adminDeviceCounts, liveUpdate, ownerView as rawOwnerView, ownerSafeView, deviceView as rawDeviceView } from './views.mjs';
import { hourlyReport, hourlyReportRange } from '../shared/hourly-cafe-report.mjs';
import { createSensorHistory } from './history.mjs';
import { SENSOR_ID } from '../server/lib/telemetry-schema.mjs';
import { cafeLocation, hasGps, requireCafeLocation } from '../shared/cafe-location.mjs';
import { parseHours, SETUP_STATUSES, NEW_CAFE_STATUSES } from '../js/live/levels.js';
import { sensorControlRoute } from './sensor-control.mjs';
export { SensorGateway } from './sensors.mjs';

// Isolate-local limiter supplements Cloudflare's platform protections. It is not
// an account-wide admission limit; production rollout must account for this.
const retryAfter=createWindowLimiter();
const verifyLogin=createLoginVerifier();
function limit(key,max,ms) {
 const wait=retryAfter(key,max,ms);
 if(wait)rateLimited(wait);
}
const DEVICE_CONTROL_PATH=/^\/api\/v1\/admin\/devices\/([^/]+)\/control$/;
const routeId=(p,re)=>re.exec(p)?.slice(1).map(x=>x===undefined?undefined:decodeURIComponent(x));
async function createUser(db,input,role,auth,onCreate) {
 const x=credentials(input);if(await first(db,'SELECT id FROM users WHERE email=?',x.email))fail(409,'email_taken','Email already registered');
 const u={id:id('usr'),email:x.email,name:x.name,role};
 const entry=['INSERT INTO users(id,email,password_hash,name,role,created_at) VALUES(?,?,?,?,?,?)',
  u.id,u.email,await auth.passwordHash(x.password),u.name,u.role,now()];
 try {
  if(onCreate)await batch(db,[entry,...onCreate(u)]);
  else await run(db,...entry);
 }catch(error){
  const message=String(error.message)+' '+String(error.cause?.message);
  if(/UNIQUE constraint failed: users.email/i.test(message))fail(409,'email_taken','Email already registered');
  if(onCreate && /malformed JSON/i.test(message))fail(409,'claim_conflict','Application already claimed');
  throw error;
 }
 return u;
}
async function handle(req,env,historyCache=new Map(),profiles,ctx,admit) {
 const u=new URL(req.url),p=u.pathname,m=req.method,db=env.DB,query=Object.fromEntries(u.searchParams);
 const expectedIntervalSec=Number(env.LS_SENSOR_EXPECTED_INTERVAL_SEC || 15),staleAfterSec=Number(env.LS_SENSOR_STALE_AFTER_SEC || 30);
 const cafeView=(db,row)=>rawCafeView(db,row,staleAfterSec),ownerView=(db,row)=>rawOwnerView(db,row,staleAfterSec),deviceView=(db,d)=>rawDeviceView(db,d,staleAfterSec);
 if(p.startsWith('/ws/browser/')) {
  if(env.LS_BROWSER_REALTIME_ENABLED!=='1'||!env.BROWSER_ROOMS)fail(404,'not_found','Browser realtime disabled');
  if(u.protocol!=='https:'&&!['127.0.0.1','localhost','[::1]'].includes(u.hostname))fail(426,'secure_transport_required','Use WSS');
  if(!/^\/ws\/browser\/[^/]+$/.test(p))fail(404,'not_found','Room not found');
  const cafe=decodeURIComponent(p.split('/').at(-1));if(!/^[A-Za-z0-9_.:-]{1,80}$/.test(cafe))fail(400,'bad_subscription','Invalid cafe');
  if(req.headers.get('origin')!==u.origin)fail(403,'bad_origin','WebSocket origin rejected');
  if(req.headers.get('upgrade')?.toLowerCase()!=='websocket')fail(426,'upgrade_required','WebSocket required');
  limit('browser-upgrade:'+(req.headers.get('cf-connecting-ip')||'local'),1000,60000);
  return env.BROWSER_ROOMS.get(env.BROWSER_ROOMS.idFromName('cafe:'+cafe)).fetch(req);
 }
 if(p==='/ws/sensors') {
  if(u.protocol!=='https:' && !['127.0.0.1','localhost','[::1]'].includes(u.hostname))fail(426,'secure_transport_required','Use WSS');
  if(u.search)fail(403,'query_not_allowed','Use the Authorization header');
  limit(`upgrade:${req.headers.get('cf-connecting-ip') || 'local'}`,60,60000);
  const d=await deviceAuth(db,req.headers.get('authorization'));
  return env.SENSORS.get(env.SENSORS.idFromName('device:'+d.id)).fetch(req);
 }
 if(!p.startsWith('/api/'))return env.ASSETS.fetch(req);
 if(m!=='GET' && m!=='HEAD') {
  const origin=req.headers.get('origin');if(origin && origin!==u.origin)fail(403,'bad_origin','Cross-origin request rejected');
 }
 enforceMediaMaintenance(env,m,p);
 const promotionResponse=await promotionsRoute(req,env,limit);if(promotionResponse)return promotionResponse;
 const reviewResponse=await reviewsRoute(req,env,limit);if(reviewResponse)return reviewResponse;
 const inventoryResponse=await inventoryRoute(req,env,limit);if(inventoryResponse)return inventoryResponse;
 const menuResponse=await menuRoute(req,env,limit,ctx);if(menuResponse)return menuResponse;
 // Floor-plan templates in KV (binding TEMPLATES); without the binding only the built-ins are listed.
 const templateResponse=await templatesRoute(req,env,limit);if(templateResponse)return templateResponse;
 if(p==='/api/v1/analytics/events' && m==='POST') {
  if(env.LS_ANALYTICS_ENABLED!=='1'||!env.ANALYTICS)fail(404,'not_found','Analytics collection disabled');
  limit('analytics:'+(req.headers.get('cf-connecting-ip')||'local'),20,60000);
  const input=await body(req,16384);let valid;try{valid=validateAnalyticsBatch(input);}catch{fail(422,'invalid_analytics','Invalid analytics batch');}
  const cafe=await first(db,"SELECT id FROM cafes WHERE id=? AND status='active'",valid.cafeId);if(!cafe)fail(404,'not_found','Cafe not found');
  for(const {sql,params,count} of analyticsItemChecks(valid.cafeId,valid.events))checkAnalyticsItems(await all(db,sql,...params),count,fail);
  return json(await env.ANALYTICS.get(env.ANALYTICS.idFromName('analytics:'+valid.cafeId)).collect(input),202);
 }
 if(p==='/api/v1/ingest/measurements' && m==='POST')return ingest(req,db,limit,env,ctx);
 if(p==='/api/v1/ready'&&m==='GET')return admit('ready',async()=>{
  const ok=await databaseReady({first:q=>first(db,q)});return json(readinessPayload(ok),ok?200:503);
 });
 if(p==='/api/v1/health') {
  if(m!=='GET')fail(405,'method_not_allowed','Method not allowed');
  try {await first(db,'SELECT id FROM devices LIMIT 1');await first(db,'SELECT message_id FROM sensor_receipts LIMIT 1');await first(db,'SELECT photo_id FROM photo_bytes LIMIT 1');return json({ok:true,api:'1',time:now(),deployment:'cloudflare',database:'d1',sensorGateway:!!env.SENSORS,transport:'polling',schema:5});}
  catch(e){if(isQuotaError(e))throw e;return json({ok:false,api:'1',deployment:'cloudflare',database:'unavailable_or_unmigrated'},503);}
 }
 if(p==='/api/v1/config')return json({poll_interval_sec:Number(env.LS_POLL_INTERVAL_SEC || 10),stale_after_sec:900,sensor_stale_after_sec:staleAfterSec,sensor_expected_interval_sec:expectedIntervalSec,stream_enabled:false,browser_realtime:env.LS_BROWSER_REALTIME_ENABLED==='1'&&!!env.BROWSER_ROOMS});
 if(p==='/api/v1/stream')return json({error:{code:'polling_required',message:'Use /api/v1/live polling'}},503,{'Retry-After':'60'});
 if((p==='/api/v1/cafes' || p==='/api/v1/live') && m==='GET')return admit('catalogue',async observe=>{
  const metered=meterReads(db,observe);
  const rows=await all(metered,"SELECT * FROM cafes WHERE status='active' ORDER BY sort_order,created_at");
  const cafes=await cafeCatalogue(metered,rows,staleAfterSec);
  return json(p.endsWith('/live')?{updates:cafes.filter(c=>c.live.mode!=='demo').map(liveUpdate),server_time:now()}:{cafes,server_time:now()});
 });
 const profile=routeId(p,/^\/api\/v1\/cafes\/([^/]+)\/profile$/);
 if(profile && m==='GET') {
  const value=await profiles.get(profile[0],()=>first(db,"SELECT id,name,category,district,address,hours,description FROM cafes WHERE id=? AND status='active'",profile[0]));
  if(!value)fail(404,'not_found','Cafe not found');return json({profile:value});
 }
 let a=routeId(p,/^\/api\/v1\/cafes\/([^/]+)$/);
 if(a && m==='GET')return admit('detail',async observe=>{
  const metered=meterReads(db,observe);
  const row=await first(metered,"SELECT * FROM cafes WHERE id=? AND status='active'",a[0]);
  if(!row)fail(404,'not_found','Cafe not found');
  return json({cafe:await cafeView(metered,row)});
 });
 const user=await session(db,req);
 const control=routeId(p,DEVICE_CONTROL_PATH);
 if(control && (m==='GET' || m==='POST'))return sensorControlRoute(req,env,user,control[0],limit);

 const mediaAdmin=await mediaAdminRoute(req,env,user,limit);if(mediaAdmin)return mediaAdmin;
 const historicalMedia=await historicalCafeMediaRoute(req,env,user,ctx);if(historicalMedia)return historicalMedia;
 const cafeMedia=await cafeMediaRoute(req,env,user,ctx,limit);if(cafeMedia)return cafeMedia;
 const update=(db,table,key,x)=>updateWithAuthorization(db,table,key,x,user,p.startsWith('/api/v1/owner/')?'owner':'admin');
 if(p==='/api/v1/admin/resources' && m==='GET') {
  guard(user,'admin');if(!user.is_super_admin)fail(403,'super_admin_required','Super Admin required');
  const stats={resources:resourceSnapshot(),cache:profiles?.metrics,features:{r2:env.LS_R2_MEDIA_ENABLED==='1',kv:env.LS_KV_PUBLIC_ENABLED==='1',analytics:env.LS_ANALYTICS_ENABLED==='1',browserRealtime:env.LS_BROWSER_REALTIME_ENABLED==='1'}};
  if(query.cafe_id&&/^[A-Za-z0-9_.:-]{1,80}$/.test(query.cafe_id)){stats.room=await env.BROWSER_ROOMS.get(env.BROWSER_ROOMS.idFromName('cafe:'+query.cafe_id)).stats();if(env.ANALYTICS)stats.analytics=await env.ANALYTICS.get(env.ANALYTICS.idFromName('analytics:'+query.cafe_id)).stats();}
  if(query.device_id&&/^[A-Za-z0-9_.:-]{1,80}$/.test(query.device_id))stats.sensor=await env.SENSORS.get(env.SENSORS.idFromName('device:'+query.device_id)).stats();
  return json(stats);
 }
 const flush=routeId(p,/^\/api\/v1\/admin\/resources\/analytics-flush\/([^/]+)$/);
 if(flush&&m==='POST'){guard(user,'admin');if(!user.is_super_admin)fail(403,'super_admin_required','Super Admin required');if(env.LS_ANALYTICS_ENABLED!=='1')fail(503,'analytics_disabled','Analytics disabled');return json(await env.ANALYTICS.get(env.ANALYTICS.idFromName('analytics:'+flush[0])).flush());}
 const analyticsRead=routeId(p,/^\/api\/v1\/(owner|admin)\/cafes\/([^/]+)\/analytics$/);
 if(analyticsRead && m==='GET') {
  const [scope,cafeId]=analyticsRead, roles=scope==='admin'?['admin']:['owner','admin'];
  const authorize=async actor=>{
   guard(actor,...roles);
   const row=await first(db,'SELECT owner_id FROM cafes WHERE id=?',cafeId);
   if(!row||(actor.role!=='admin'&&row.owner_id!==actor.id))fail(404,'not_found','Cafe not found');
  };
  await authorize(user);
  limit(`analytics-read:${user.id}`,60,60000);
  const summary=await readAnalytics(db,cafeId,query);
  await authorize(await session(db,req));
  if(query.format==='csv')return new Response(analyticsCsv(summary),{headers:analyticsCsvHeaders(summary)});
  return json(summary);
 }
 const auth=env.SENSORS.get(env.SENSORS.idFromName('auth'));
 const registerUser=(db,input,role='user',onCreate)=>createUser(db,input,role,auth,onCreate);
 const userAccess=createUserAccess({sql:{first:(query,...args)=>first(db,query,...args),all:(query,...args)=>all(db,query,...args),batch:entries=>batch(db,entries)},hashPassword:password=>auth.passwordHash(password),verifyPassword:(password,hash)=>auth.passwordVerify(password,hash),fail,id});
 const cafeOwnership=createCafeOwnership({sql:{first:(query,...args)=>first(db,query,...args),batch:entries=>batch(db,entries)},fail,id});
 if(p==='/api/v1/auth/reauthenticate' && m==='POST'){limit(`reauth:${user?.id}:${req.headers.get('cf-connecting-ip')}`,10,900000);return json(await userAccess.reauthenticate(user,(await body(req)).password));}
 if(p==='/api/v1/admin/users' || /^\/api\/v1\/admin\/users\/[^/]+(?:\/password)?$/.test(p) || p==='/api/v1/admin/audit') {
  guard(user,'admin');limit(`user-management:${user.id}`,30,60000);
  if(p==='/api/v1/admin/users' && m==='GET')return json({users:await userAccess.list(user,query.role)});
  if(p==='/api/v1/admin/users' && m==='POST')return json({user:await userAccess.create(user,await body(req))},201);
  const target=routeId(p,/^\/api\/v1\/admin\/users\/([^/]+)(\/password)?$/);
  if(target && !target[1] && m==='PATCH')return json({user:await userAccess.update(user,target[0],await body(req))});
  if(target?.[1] && m==='POST')return json({user:await userAccess.resetPassword(user,target[0],await body(req))});
  if(p==='/api/v1/admin/audit' && m==='GET')return json({events:await userAccess.audit(user)});
  fail(405,'method_not_allowed','Method not allowed');
 }

 const partnerResponse=await partner(req,db,user,registerUser,limit,env,admit);if(partnerResponse)return partnerResponse;
 if(p==='/api/v1/auth/register' && m==='POST') {if(env.LS_PUBLIC_REGISTRATION_ENABLED!=='1')fail(403,'registration_disabled','Contact LiveSpace to create an account');limit(`register:${req.headers.get('cf-connecting-ip')}`,10,3600000);const user=await registerUser(db,await body(req));return json({user:publicUser(user)},201,{'Set-Cookie':await startSession(db,user.id,req)});}
 if(p==='/api/v1/auth/login' && m==='POST') {
  limit(`login:${req.headers.get('cf-connecting-ip')}`,20,900000);
  const found=await verifyLogin(await body(req),{
   lookup:email=>first(db,`SELECT u.*, ${SUPER_ADMIN_SELECT} FROM users u WHERE email=?`,email),
   verify:(password,hash)=>auth.passwordVerify(password,hash),
   onLimit:rateLimited
  });
  if(!found)fail(401,'invalid_credentials','Invalid email or password');
  return json({user:publicUser(found)},200,{'Set-Cookie':await startSession(db,found.id,req,found.auth_version)});
 }
 if(p==='/api/v1/auth/me'){guard(user);return json({user:publicUser(user)});}
 if(p==='/api/v1/auth/logout' && m==='POST'){const t=/(?:^|;\s*)ls_session=([^;]+)/.exec(req.headers.get('cookie') || '')?.[1];if(t)await run(db,'DELETE FROM sessions WHERE token_hash=?',sha(t));return json({ok:true},200,{'Set-Cookie':`ls_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${u.protocol==='https:'?'; Secure':''}`});}
 if(p.startsWith('/api/v1/me/favorites')) {
  guard(user);a=routeId(p,/^\/api\/v1\/me\/favorites\/([^/]+)$/);
  if(a && m==='PUT'){if(!await first(db,"SELECT id FROM cafes WHERE id=? AND status='active'",a[0]))fail(404,'not_found','Cafe not found');await run(db,'INSERT OR IGNORE INTO favorites(user_id,cafe_id,created_at) VALUES(?,?,?)',user.id,a[0],now());}
  else if(a && m==='DELETE')await run(db,'DELETE FROM favorites WHERE user_id=? AND cafe_id=?',user.id,a[0]);
  else if(p.endsWith('/merge') && m==='POST'){const x=await body(req);if(Array.isArray(x.cafe_ids))for(const c of x.cafe_ids.slice(0,100))if(typeof c==='string')await run(db,"INSERT OR IGNORE INTO favorites(user_id,cafe_id,created_at) SELECT ?,id,? FROM cafes WHERE id=? AND status='active'",user.id,now(),c);}
  else if(m!=='GET' || a)fail(405,'method_not_allowed','Method not allowed');
  return json({favorites:(await all(db,'SELECT cafe_id FROM favorites WHERE user_id=? ORDER BY created_at',user.id)).map(x=>x.cafe_id)});
 }
 a=routeId(p,/^\/api\/v1\/(?:(owner|admin)\/)?cafes\/([^/]+)\/sensor-history$/);
 if(a && m==='GET') {
  const [scope,cafeId]=a;
  const authorize=async actor=>{
   if(scope) guard(actor,...(scope==='admin'?['admin']:['owner','admin']));
   const row=await first(db,'SELECT id,owner_id,status,data_mode FROM cafes WHERE id=?',cafeId);
   if(!row || (!scope && (row.status!=='active'||row.data_mode!=='live'))
     || (scope==='owner' && actor.role!=='admin' && row.owner_id!==actor.id))fail(404,'not_found','Cafe not found');
  };
  if(!scope)limit(`history:${req.headers.get('cf-connecting-ip')}`,120,60000);
  await authorize(user);
  // Authorization above is deliberately outside result caching, including hits.
  const config={sensorExpectedIntervalSec:expectedIntervalSec,sensorStaleAfterSec:staleAfterSec};
  const selection=createSensorHistory(db,config).options(query);
  // Only parameters that shape the result affect cache identity. A missing
  // date remains relative, as in the existing shared ten-minute cache.
  const key=JSON.stringify([cafeId,!!scope,selection.source,selection.interval,selection.limit,
   query.since?selection.from:null,query.until?selection.to:null,selection.deviceId]);
  let cached=historyCache.get(key);
  if(!cached || cached.until<=Date.now()) {
   const entry={until:Date.now()+600000};
   entry.promise=admit(scope?'privateHistory':'publicHistory',async observe=>{
    if(historyCache.size>=128)historyCache.delete(historyCache.keys().next().value);
    historyCache.set(key,entry);
    const data=await createSensorHistory(meterReads(db,observe),config).read(cafeId,query,{privateView:!!scope,selection});
    entry.data=data;
    return data;
   });
   entry.promise.catch(()=>{if(historyCache.get(key)===entry)historyCache.delete(key);});
   cached=entry;
  }
  if(cached.data)return json(cached.data);
  const data=await cached.promise;
  if(scope)await authorize(await session(db,req));
  return json(data);
 }
 const report=routeId(p,/^\/api\/v1\/owner\/cafes\/([^/]+)\/report$/);
 if(report && m==='GET'){
  const authorize=async actor=>{
   guard(actor,'owner','admin');
   const row=await first(db,'SELECT id,data_mode FROM cafes WHERE id=? AND owner_id=?',report[0],actor.id);
   if(!row)fail(404,'not_found','Cafe not found');
   return row;
  };
  const row=await authorize(user);
  limit(`owner-report:${user.id}`,60,60000);
  const range=hourlyReportRange(query,fail);
  const data=row.data_mode==='demo'||range.since===range.until?null:await admit('privateHistory',observe=>
   createSensorHistory(meterReads(db,observe),{sensorExpectedIntervalSec:expectedIntervalSec,sensorStaleAfterSec:staleAfterSec})
    .read(row.id,range,{privateView:true,aggregatesOnly:true}));
  await authorize(await session(db,req));
  return json(hourlyReport(range,data));
 }
 if(p==='/api/v1/owner/cafes' && m==='GET'){guard(user,'owner','admin');const rows=await all(db,'SELECT * FROM cafes WHERE owner_id=? ORDER BY created_at',user.id);return json({cafes:await ownerCatalogue(db,rows,staleAfterSec)});}
 a=routeId(p,/^\/api\/v1\/owner\/cafes\/([^/]+)$/);
 if(a && m==='PATCH') {
  guard(user,'owner','admin');const row=await first(db,'SELECT * FROM cafes WHERE id=? AND owner_id=?',a[0],user.id);if(!row)fail(404,'not_found','Cafe not found');
  const x=await body(req),next={};for(const [k,max]of [['hours',20],['phone',30],['contact_name',80],['description',1000],['address',200],['district',40]])if(x[k]!=null){if(typeof x[k]!=='string' || x[k].length>max)fail(422,'validation_failed','Invalid '+k);next[k]=x[k].trim();}
  if(next.hours && !parseHours(next.hours))fail(422,'validation_failed','Invalid hours');await update(db,'cafes',row.id,{...next,updated_at:now()});return json({cafe:ownerSafeView(await ownerView(db,await first(db,'SELECT * FROM cafes WHERE id=?',row.id)))});
 }
 if(p.startsWith('/api/v1/admin/')) {
  guard(user,'admin');
  const secureBatch=entries=>authorizedBatch({batch:entries=>batch(db,entries)},fail,user,null,'admin',entries);
  const secureRun=(q,...args)=>secureBatch([[q,...args]]);
  if(p==='/api/v1/admin/overview' && m==='GET')return admit('overview',async observe=>{
   const metered=meterReads(db,observe);
   const count=async(sql,...args)=>(await first(metered,sql,...args)).n;
   const cafeCounts=await first(metered,"SELECT COUNT(*) AS cafes,COUNT(CASE WHEN status='active' THEN 1 END) AS active FROM cafes");
   const deviceCounts=await adminDeviceCounts(metered,staleAfterSec);
   return json({...cafeCounts,pending_applications:await count("SELECT COUNT(*) n FROM applications a JOIN cafes c ON c.id=a.cafe_id WHERE c.status NOT IN ('active','rejected')"),owners:await count("SELECT COUNT(*) n FROM users WHERE role='owner'"),...deviceCounts,measurements_24h:await count('SELECT COUNT(*) n FROM measurements WHERE received_at>?',new Date(Date.now()-86400000).toISOString()),stream_clients:0,config:{poll_interval_sec:10,stale_after_sec:900,device_offline_sec:600,visualization_provider:'manual'}});
  });
  if(p==='/api/v1/admin/applications' && m==='GET')return json({applications:(await all(db,`SELECT a.id,a.cafe_id,a.created_at,a.form,a.owner_id IS NOT NULL has_owner,c.status,c.name,u.email owner_email,(SELECT COUNT(*) FROM application_photos p WHERE p.application_id=a.id) photo_count FROM applications a JOIN cafes c ON c.id=a.cafe_id LEFT JOIN users u ON u.id=a.owner_id ORDER BY a.created_at DESC`)).map(r=>({...r,has_owner:!!r.has_owner,form:parse(r.form,{})}))});
  if(p==='/api/v1/admin/cafes' && m==='GET')return json({cafes:await all(db,`SELECT c.*,u.email owner_email,(SELECT COUNT(*) FROM devices d WHERE d.cafe_id=c.id AND d.revoked_at IS NULL) device_count,(SELECT MAX(ts) FROM measurements m WHERE m.cafe_id=c.id) last_measurement_at,(SELECT id FROM applications a WHERE a.cafe_id=c.id LIMIT 1) application_id,json_extract(c.visualization,'$.status') visualization_status FROM cafes c LEFT JOIN users u ON u.id=c.owner_id ORDER BY sort_order,created_at`)});
  // Register a café from the admin dashboard: the same rules and response as server/routes/admin.mjs.
  if(p==='/api/v1/admin/cafes' && m==='POST'){limit(`cafe-create:${user.id}:${req.headers.get('cf-connecting-ip')}`,30,60000);const {owner_email:ownerEmail=null,status='contacting',...fields}=await body(req);if(typeof fields.name!=='string' || !fields.name.trim())fail(422,'validation_failed','Кафены нэр оруулна уу',{name:'заавал'});if(!NEW_CAFE_STATUSES.includes(status))fail(400,'bad_request','Invalid status');const x={...cleanCafe(fields),...cafeLocation(fields,{},fail)};const cafeId=id('cafe'),t=now(),row={...x,id:cafeId,status,created_at:t,updated_at:t};await secureBatch([[`INSERT INTO cafes(${Object.keys(row).join(',')}) VALUES(${Object.keys(row).map(()=>'?').join(',')})`,...Object.values(row)],['INSERT INTO status_history(cafe_id,from_status,to_status,note,actor_id,at) VALUES(?,NULL,?,?,?,?)',cafeId,status,'Админ бүртгэсэн',user.id,t]]);let owner=null,ownerError=null;if(typeof ownerEmail==='string' && ownerEmail.trim()){try{owner=(await cafeOwnership.setOwner(user,cafeId,{email:ownerEmail.trim()})).owner;}catch(e){ownerError=e.message;}}return json({cafe:{id:cafeId,name:row.name,status},owner,owner_error:ownerError},201);}
  a=routeId(p,/^\/api\/v1\/admin\/cafes\/([^/]+)(?:\/(status|visualization|owner))?$/);
  if(a) {
   const row=await first(db,'SELECT * FROM cafes WHERE id=?',a[0]);if(!row)fail(404,'not_found','Cafe not found');
   if(a[1]==='owner' && m==='PUT'){limit(`cafe-owner:${user.id}:${req.headers.get('cf-connecting-ip')}`,30,60000);return json(await cafeOwnership.setOwner(user,row.id,await body(req)));}
   if(m==='GET' && !a[1])return json({cafe:{...await ownerView(db,row),owner:row.owner_id?publicUser(await first(db,'SELECT * FROM users WHERE id=?',row.owner_id)):null,public:row.status==='active'?await cafeView(db,row):null}});
   if(m==='PATCH' && !a[1]){
    const input=await body(req),location=cafeLocation(input,row,fail),x={...cleanCafe(input),...location};
    if(Object.keys(location).length || x.data_mode!==undefined){
     if(row.status==='active' && (hasGps(row) || x.data_mode==='live' && row.data_mode!=='live'))requireCafeLocation({...row,...x},fail);
     await secureBatch([[`UPDATE cafes SET ${Object.keys(x).map(key=>key+'=?').join(',')},updated_at=? WHERE ${CAFE_LOCATION_MATCH}`,...Object.values(x),now(),...cafeLocationValues(row)],CAFE_LOCATION_CHANGED]);
    }else await update(db,'cafes',row.id,{...x,updated_at:now()});
    return json({ok:true});
   }
   if(a[1]==='visualization' && m==='PUT'){
    const x=await body(req,VISUALIZATION_BODY_LIMIT);
    if(!['not_started','in_progress','ready'].includes(x.status))fail(400,'bad_request','Invalid visualization status');
    const latest=await first(db,'SELECT visualization FROM cafes WHERE id=?',row.id);
    if(!latest)fail(404,'not_found','Cafe not found');
    const current=parse(latest.visualization,{});
    const layout=resolveVisualizationLayout(x.layout,current.layout,message=>fail(400,'bad_request',message));
    if(x.status==='ready' && !layout)fail(400,'bad_request','Ready visualization needs layout');
    const visualization={...current,status:x.status,layout,notes:typeof x.notes==='string'?x.notes.slice(0,2000):current.notes || '',generator:'manual',updated_at:now()};
    await secureBatch([
     ['UPDATE cafes SET visualization=?,updated_at=? WHERE id=? AND visualization IS ?',JSON.stringify(visualization),now(),row.id,latest.visualization],
     ["SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'visualization_changed' END)"]
    ]);
    return json({visualization});
   }
   if(a[1]==='status' && m==='POST'){const x=await body(req);if(!SETUP_STATUSES.includes(x.status))fail(400,'bad_request','Invalid status');if(x.status==='active' && row.status!=='active')requireCafeLocation(row,fail);await secureBatch([[`UPDATE cafes SET status=?,updated_at=? WHERE ${CAFE_LOCATION_MATCH}`,x.status,now(),...cafeLocationValues(row)],CAFE_LOCATION_CHANGED,['INSERT INTO status_history(cafe_id,from_status,to_status,note,actor_id,at) VALUES(?,?,?,?,?,?)',row.id,row.status,x.status,String(x.note || '').slice(0,500),user.id,now()]]);return json({ok:true,status:x.status});}
  }
  const suggest=routeId(p,/^\/api\/v1\/admin\/cafes\/([^/]+)\/visualization\/suggest$/);
  if(suggest && m==='POST'){const cafe=await first(db,'SELECT * FROM cafes WHERE id=?',suggest[0]);if(!cafe)fail(404,'not_found','Cafe not found');const app=await first(db,'SELECT form FROM applications WHERE cafe_id=? LIMIT 1',cafe.id);return json({suggestion:await ruleBasedProvider.suggest({cafe,form:parse(app?.form,{})})});}
  if(p==='/api/v1/admin/devices' && m==='GET'){const rows=await all(db,`SELECT d.*,c.name cafe_name FROM devices d LEFT JOIN cafes c ON c.id=d.cafe_id ${query.cafe_id?'WHERE d.cafe_id=?':''} ORDER BY d.created_at DESC`,...(query.cafe_id?[query.cafe_id]:[]));return json({devices:await Promise.all(rows.map(d=>deviceView(db,d)))});}
  if(p==='/api/v1/admin/devices' && m==='POST') {
   const x=await body(req);if(typeof x.cafe_id!=='string' || !await first(db,'SELECT id FROM cafes WHERE id=?',x.cafe_id))fail(422,'validation_failed','Existing cafe_id required');
   const deviceId=x.id || id('dev');if(typeof deviceId!=='string' || !SENSOR_ID.test(deviceId) || !['sensor','camera','gateway','simulator'].includes(x.kind || 'sensor') || (x.is_test!=null && typeof x.is_test!=='boolean'))fail(422,'validation_failed','Invalid device');
   if(await first(db,'SELECT id FROM devices WHERE id=?',deviceId))fail(409,'device_exists','Device ID already registered');
   if(x.label!=null && (typeof x.label!=='string' || x.label.length>100))fail(422,'validation_failed','Invalid label');
   const t=token('lsd_');await secureRun('INSERT INTO devices(id,cafe_id,label,kind,is_test,token_hash,created_at) VALUES(?,?,?,?,?,?,?)',deviceId,x.cafe_id,x.label || '',x.kind || 'sensor',x.is_test || x.kind==='simulator'?1:0,sha(t),now());return json({device:await deviceView(db,await first(db,'SELECT * FROM devices WHERE id=?',deviceId)),token:t},201);
  }
  a=routeId(p,/^\/api\/v1\/admin\/devices\/([^/]+)(?:\/(token))?$/);
  if(a) {
   const d=await first(db,'SELECT * FROM devices WHERE id=?',a[0]);if(!d)fail(404,'not_found','Device not found');
   if(a[1]==='token' && m==='POST'){if(d.revoked_at)fail(409,'device_revoked','Device revoked');const t=token('lsd_');await update(db,'devices',d.id,{token_hash:sha(t),connection_status:'offline'});return json({token:t});}
   if(m==='DELETE'){await update(db,'devices',d.id,{revoked_at:now(),connection_status:'offline'});return json({ok:true});}
   if(m==='PATCH') {
    const x=await body(req),next={};if(x.cafe_id!==undefined){if(typeof x.cafe_id!=='string' || !await first(db,'SELECT id FROM cafes WHERE id=?',x.cafe_id))fail(422,'validation_failed','Invalid cafe');next.cafe_id=x.cafe_id;}
    if(x.kind!==undefined){if(!['sensor','camera','gateway','simulator'].includes(x.kind))fail(422,'validation_failed','Invalid kind');next.kind=x.kind;}
    for(const k of ['enabled','is_test'])if(x[k]!==undefined){if(typeof x[k]!=='boolean')fail(422,'validation_failed','Boolean required');next[k]=Number(x[k]);}
    if((next.kind || d.kind)==='simulator')next.is_test=1;
    if(x.label!==undefined){if(typeof x.label!=='string' || x.label.length>100)fail(422,'validation_failed','Invalid label');next.label=x.label;}
    await update(db,'devices',d.id,{...next,connection_status:'offline'});return json({device:await deviceView(db,await first(db,'SELECT * FROM devices WHERE id=?',d.id))});
   }
  }

  if(p==='/api/v1/admin/measurements' && m==='GET'){let where=[],args=[];for(const k of ['cafe_id','device_id'])if(query[k]){where.push(`${k}=?`);args.push(query[k]);}if(query.since){where.push('ts>=?');args.push(query.since);}if(query.before){where.push('id<?');args.push(Number(query.before));}const n=Math.min(500,Math.max(1,Number(query.limit)||100));return json({measurements:(await all(db,`SELECT * FROM measurements ${where.length?'WHERE '+where.join(' AND '):''} ORDER BY id DESC LIMIT ?`,...args,n)).map(r=>({...r,is_test:!!r.is_test,raw:parse(r.raw)}))});}
 }
 fail(404,'not_found','Endpoint not available');
}
// Reject a stale location or activation write if another request changed the row.
const CAFE_LOCATION_MATCH='id=? AND status=? AND data_mode=? AND lat IS ? AND lng IS ? AND map_x IS ? AND map_y IS ?';
const cafeLocationValues=row=>[row.id,row.status,row.data_mode,row.lat,row.lng,row.map_x,row.map_y];
const CAFE_LOCATION_CHANGED=["SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'location_changed' END)"];

async function updateWithAuthorization(db,table,key,x,actor,scope) {const keys=Object.keys(x);if(keys.length)await authorizedBatch({batch:entries=>batch(db,entries)},fail,actor,scope==='owner'?key:null,scope,[[`UPDATE ${table} SET ${keys.map(k=>`${k}=?`).join(',')} WHERE id=?`,...Object.values(x),key]]);}
function cleanCafe(x) {
 const out={};const text={name:80,category:40,district:40,address:200,hours:20,phone:30,contact_name:80,email:200,description:1000};
 for(const [k,max]of Object.entries(text))if(k in x){if(typeof x[k]!=='string' || x[k].length>max || (k==='hours' && !parseHours(x[k])))fail(422,'validation_failed','Invalid '+k);out[k]=x[k].trim();}
 for(const [k,min,max,int]of [['total_seats',1,2000,true],['sort_order',0,100000,true]])if(k in x){if(x[k]!==null && (!Number.isFinite(x[k]) || x[k]<min || x[k]>max || (int&&!Number.isInteger(x[k]))))fail(422,'validation_failed','Invalid '+k);out[k]=x[k];}
 if('data_mode'in x){if(!['demo','live'].includes(x.data_mode))fail(422,'validation_failed','Invalid data mode');out.data_mode=x.data_mode;}
 if('tags'in x){if(!Array.isArray(x.tags)||!x.tags.every(t=>typeof t==='string'&&t.length<=30))fail(422,'validation_failed','Invalid tags');out.tags=JSON.stringify(x.tags.slice(0,10));}
 if('demo'in x){if(x.demo!==null && (typeof x.demo!=='object'||Array.isArray(x.demo)))fail(422,'validation_failed','Invalid demo');out.demo=x.demo===null?null:JSON.stringify(x.demo);}
 return out;
}
// Application API work (including bounded image JSON processing) runs in a
// SQLite-backed DO with the platform's DO CPU budget, rather than the 10 ms
// Free HTTP Worker budget. D1 remains the application database.
export class AppBackend extends DurableObject {
 // This existing singleton DO owns disposable public live state and shared history
 // results. D1 remains the durable source and only credential store. No private
 // response or authorization decision enters the public cache.
 constructor(ctx,env) { super(ctx,env);this.ctx=ctx;this.env=env;this.admit=createQuotaAdmission();this.cache=new Map();this.historyCache=new Map();this.pending=new Map();this.quotaUntil=0;this.generation=0;this.profiles=new PublicProfileCache({kv:env.PUBLIC_CACHE,storage:ctx.storage,enabled:env.LS_KV_PUBLIC_ENABLED==='1'}); }
 async fetch(req) {
  const u=new URL(req.url),p=u.pathname;
  const publicPath=p==='/api/v1/live' || p==='/api/v1/cafes' || /^\/api\/v1\/cafes\/[^/]+$/.test(p);
  const ttl=req.method==='GET'?(p==='/api/v1/health'?60000:publicPath?5000:0):0,key=p; // public projections ignore cookies and query parameters
  try {
   if(this.quotaUntil>Date.now())return error(new Error('D1 daily read limit exceeded'));
   if(ttl) {
    const generation=this.generation,pendingKey=generation+':'+key;
    const saved=this.cache.get(key);if(saved?.until>Date.now())return saved.response.clone();
    if(this.pending.has(pendingKey))return (await this.pending.get(pendingKey)).clone();
    const task=handle(req,this.env,this.historyCache,this.profiles,this.ctx,this.admit).then(response=>{
     if(response.ok && generation===this.generation){if(this.cache.size>=256)this.cache.delete(this.cache.keys().next().value);this.cache.set(key,{until:Date.now()+ttl,response:response.clone()});}
     return response;
    }).finally(()=>this.pending.delete(pendingKey));
    this.pending.set(pendingKey,task);return (await task).clone();
   }
   // Auth and management always execute. Successful mutations invalidate cached
   // public projections so disabling devices/hiding cafes cannot serve old state.
   const deviceMutation=req.method!=='GET'?/^\/api\/v1\/admin\/devices\/([^/]+)(?:\/token)?$/.exec(p):null;
   const previous=deviceMutation?await first(this.env.DB,'SELECT cafe_id FROM devices WHERE id=?',decodeURIComponent(deviceMutation[1])):null;
   const response=await handle(req,this.env,this.historyCache,this.profiles,this.ctx,this.admit);
   if(req.method!=='GET' && response.ok && !DEVICE_CONTROL_PATH.test(p) && !/^\/api\/v1\/(?:(?:owner|admin)\/)?cafes\/[^/]+\/(?:menu|inventory|reviews|ratings|promotions)(?:\/|$)/.test(p)){if(previous)this.ctx.waitUntil(Promise.resolve(notifyCafe(this.env,previous.cafe_id)).catch(()=>{}));this.generation++;this.cache.clear();const cafe=/^\/api\/v1\/(?:admin\/|owner\/)?cafes\/([^/]+)/.exec(p)?.[1];if(cafe){const id=decodeURIComponent(cafe);await this.profiles.invalidate(id);this.ctx.waitUntil(Promise.resolve(notifyCafe(this.env,id,true)).catch(()=>{}));}}
   return response;
  }catch(e){if(isQuotaError(e))this.quotaUntil=Date.now()+900000;return error(e);}
 }
}
export default {async fetch(req,env,ctx){try{
 const path=new URL(req.url).pathname;
 if((path.startsWith('/api/')||path.startsWith('/ws/')) && path.includes('%')){
  try { decodeURI(path); } catch { fail(400,'bad_request','Invalid request path encoding'); }
 }
 if(req.method==='GET' && path==='/api/v1/config' && globalThis.caches?.default){
  const cached=await caches.default.match(req);if(cached)return cached;
  const response=await env.BACKEND.get(env.BACKEND.idFromName('application')).fetch(req);
  if(response.ok){const copy=new Response(response.body,response);copy.headers.set('Cache-Control','public, max-age=60');ctx.waitUntil(caches.default.put(req,copy.clone()));return copy;}
  return response;
 }
 if(req.method==='HEAD' && path==='/api/v1/health'){
  const response=await env.BACKEND.get(env.BACKEND.idFromName('application')).fetch(new Request(req,{method:'GET'}));
  return new Response(null,{status:response.status,headers:response.headers});
 }
 if(path.startsWith('/api/'))return env.BACKEND.get(env.BACKEND.idFromName('application')).fetch(req);
 return await handle(req,env);
}catch(e){return error(e);}}};
