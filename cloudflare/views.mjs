import { publicGps } from '../shared/cafe-location.mjs';
import { all, first, parse, source } from './core.mjs';
import { noiseLevel, wifiLevel, occupancyPercent, openState, ulaanbaatarMinutes, walkFrom } from '../js/live/levels.js';
export function status(d,ts=null,staleAfterSec=30) {
 if(d.revoked_at || !d.enabled) return 'disabled';
 if(d.connection_status==='offline' || (d.last_seen_at && Date.now()-Date.parse(d.last_seen_at)>600000)) return 'offline';
 return ts && Date.now()-Date.parse(ts)>staleAfterSec*1000 ? 'stale':'online';
}
export async function deviceView(db,d,staleAfterSec=30) {
 const latest=await first(db,'SELECT ts FROM measurements WHERE device_id=? AND cafe_id=? AND data_source=? AND message_id IS NOT NULL ORDER BY ts DESC,id DESC LIMIT 1',d.id,d.cafe_id,source(d));
 return deviceProjection(d,latest?.ts,staleAfterSec);
}
function deviceProjection(d,ts,staleAfterSec) {
 const {token_hash,control_generation,...safe}=d; const s=status(d,ts,staleAfterSec);
 return {...safe,is_test:!!d.is_test,enabled:!!d.enabled,last_status:parse(d.last_status),status:s,online:s==='online'};
}
const SNAPSHOT_ROWS=`SELECT m.*,d.connection_status,d.enabled,d.revoked_at,d.last_seen_at FROM devices d
 JOIN measurements m ON m.id=(SELECT id FROM measurements WHERE device_id=d.id AND cafe_id=d.cafe_id
 AND data_source=? AND message_id IS NOT NULL ORDER BY ts DESC,id DESC LIMIT 1)
 WHERE d.cafe_id=? AND d.revoked_at IS NULL
 AND ?=CASE WHEN d.is_test=1 OR d.kind='simulator' THEN 'simulated' ELSE 'real' END
 ORDER BY m.ts DESC,m.id DESC`;

export async function snapshot(db,cafeId,dataSource,staleAfterSec=30) {
 const rows=await all(db,SNAPSHOT_ROWS,dataSource,cafeId,dataSource);
 return snapshotProjection(rows,dataSource,staleAfterSec);
}
function snapshotProjection(rows,dataSource,staleAfterSec) {
 if(!rows.length)return null;
 const people=rows.find(r=>r.observed_people!=null),noise=rows.find(r=>r.noise_dbfs!=null || r.noise_db!=null || r.noise_rms!=null);
 const states=rows.map(r=>status(r,r.ts,staleAfterSec));const stale=r=>!r || Date.now()-Date.parse(r.ts)>staleAfterSec*1000;
 return {dataSource,timestamp:rows[0].ts,receivedAt:rows[0].received_at,status:states.includes('online')?'online':states.includes('stale')?'stale':'offline',observedPeople:people?.observed_people??null,confidence:people?.occupancy_confidence??null,peopleTimestamp:people?.ts??null,peopleStale:stale(people),noise:{rms:noise?.noise_rms??null,dbfs:noise?.noise_dbfs??null,estimatedDbSpl:noise?.noise_calibrated?noise.noise_db:null,calibrated:!!noise?.noise_calibrated},noiseTimestamp:noise?.ts??null,noiseStale:stale(noise),deviceCount:rows.length,aggregation:'latest_observation'};
}
const LEGACY_ROWS = `SELECT * FROM measurements WHERE cafe_id=? AND is_test=?
 AND (available_seats IS NOT NULL OR occupied_seats IS NOT NULL OR noise_db IS NOT NULL OR wifi_quality IS NOT NULL OR wifi_down_mbps IS NOT NULL)
 ORDER BY ts DESC,id DESC LIMIT 30`;

export async function liveSummary(db,row,staleAfterSec=30) {
 if(row.data_mode==='demo')return demoLive();
 const real=await snapshot(db,row.id,'real',staleAfterSec);
 const legacy=await all(db,LEGACY_ROWS,row.id,0);
 const sim=real||legacy.length?null:await snapshot(db,row.id,'simulated',staleAfterSec);
 const testRows=real||legacy.length?[]:await all(db,LEGACY_ROWS,row.id,1);
 return liveProjection(real,legacy,sim,testRows,staleAfterSec);
}
const demoLive=()=>({mode:'demo',updated_at:null,stale:false});
function liveProjection(real,legacy,sim,testRows,staleAfterSec) {
 const sensor=real || (legacy.length?null:sim);
 const rows=legacy.length?legacy:real?[]:testRows;
 if(!sensor && !rows.length)return {mode:'none',updated_at:null,stale:false};
 const seats=rows.find(r=>r.available_seats!=null || r.occupied_seats!=null),noise=rows.find(r=>r.noise_db!=null),wifi=rows.find(r=>r.wifi_quality!=null || r.wifi_down_mbps!=null);
 const updated=[sensor?.timestamp,...rows.map(r=>r.ts)].filter(Boolean).sort().at(-1);
 return {mode:real || legacy.length?'live':'test',updated_at:updated,stale:Date.now()-Date.parse(updated)>(sensor?staleAfterSec*1000:900000),...(sensor?{sensor}:{}),...(seats?{available_seats:seats.available_seats,occupied_seats:seats.occupied_seats,total_seats:seats.total_seats,free_pct:occupancyPercent(seats)==null?null:100-occupancyPercent(seats)}:{}),...(noise?{noise_db:noise.noise_db,noise_level:noiseLevel(noise.noise_db)}:{}),...(wifi?{wifi_quality:wifi.wifi_quality,wifi_level:wifiLevel(wifi.wifi_quality),wifi_mbps:wifi.wifi_down_mbps}:{})};
}
export async function cafeView(db,row,staleAfterSec=30) {
 return cafeProjection(row,await liveSummary(db,row,staleAfterSec));
}
function cafeProjection(row,live) {
 const visualization=parse(row.visualization,{});
 const base={id:row.id,name:row.name,x:row.map_x,y:row.map_y,hours:row.hours,tags:parse(row.tags,[]),category:row.category,district:row.district,address:row.address,description:row.description,visualization:{status:visualization.status || 'not_started',layout:visualization.status==='ready'?visualization.layout || null:null}};
 if(row.data_mode==='demo' && parse(row.demo))return {...base,...parse(row.demo),...publicGps(row),live};
 const {open,opens}=openState(row.hours,ulaanbaatarMinutes()),{dist,walk}=walkFrom(row.map_x??500,row.map_y??340),has=['live','test'].includes(live.mode);
 return {...base,...publicGps(row),dist,walk,open,opens,note:row.description.slice(0,120),status_text:has?null:'Бодит хэмжилт хараахан ирээгүй',occ:live.free_pct!=null?100-live.free_pct:null,sound:live.noise_level||0,wifi:live.wifi_level||0,mbps:live.wifi_mbps!=null?Math.round(live.wifi_mbps):null,live};
}
export const liveUpdate=c=>({id:c.id,lat:c.lat,lng:c.lng,x:c.x,y:c.y,open:c.open,opens:c.opens,status_text:c.status_text??null,occ:c.occ,sound:c.sound,wifi:c.wifi,mbps:c.mbps,live:c.live});
export async function ownerView(db,row,staleAfterSec=30) {
 const app=await first(db,'SELECT * FROM applications WHERE cafe_id=? ORDER BY created_at LIMIT 1',row.id);
 const photos=app?await all(db,'SELECT id,mime,size,position FROM application_photos WHERE application_id=? ORDER BY position',app.id):[];
 const devices=await all(db,'SELECT * FROM devices WHERE cafe_id=? AND revoked_at IS NULL',row.id);
 const projectedDevices=await Promise.all(devices.map(d=>deviceView(db,d,staleAfterSec)));
 const history=await all(db,'SELECT from_status,to_status,note,at FROM status_history WHERE cafe_id=? ORDER BY id',row.id);
 return ownerProjection(row,app,photos,projectedDevices,history,await liveSummary(db,row,staleAfterSec));
}
function ownerProjection(row,app,photos,devices,history,live) {
 const visualization=parse(row.visualization,{status:'not_started'});
 return {...row,owner_id:undefined,demo:undefined,tags:parse(row.tags,[]),application:app?{id:app.id,created_at:app.created_at,form:parse(app.form,{}),photos:photos.map(p=>({...p,url:`/api/v1/files/photos/${p.id}`}))}:null,devices,history,visualization,live};
}
// Owner-facing projection (parity with Node ownerCafeView): no admin visualization notes/generator, no unlisted row columns.
const OWNER_FIELDS=['id','name','status','data_mode','category','district','address','hours','phone','contact_name','email','description','tags','total_seats','created_at','updated_at','application','devices','history','live'];
export function ownerSafeView(view) {
 const out=Object.fromEntries(OWNER_FIELDS.map(k=>[k,view[k]??null]));const v=view.visualization||{};
 out.visualization={status:v.status||'not_started',layout:v.status==='ready'?v.layout||null:null,updated_at:v.updated_at||null};return out;
}

// Bound SQL parameter counts and retain the indexed per-café LIMIT for legacy
// data. D1 allows five SELECT terms per compound statement.
async function selectChunks(db,ids,query,size=50) {
 const rows=[];
 for(let i=0;i<ids.length;i+=size){
  const slice=ids.slice(i,i+size);
  const [sql,...args]=query(slice);
  for(const row of await all(db,sql,...args))rows.push(row);
 }
 return rows;
}
const placeholders=ids=>ids.map(()=>'?').join(',');
function groupRows(rows,key) {
 const grouped=new Map();
 for(const row of rows){
  const id=key(row);
  if(!grouped.has(id))grouped.set(id,[]);
  grouped.get(id).push(row);
 }
 return grouped;
}
const SOURCE_SQL="CASE WHEN d.is_test=1 OR d.kind='simulator' THEN 'simulated' ELSE 'real' END";
export async function adminDeviceCounts(db,staleAfterSec=30) {
 const devices=await all(db,`SELECT d.enabled,d.connection_status,d.last_seen_at,
  CASE WHEN d.enabled AND d.connection_status<>'offline' THEN (
   SELECT ts FROM measurements WHERE device_id=d.id AND cafe_id=d.cafe_id
   AND data_source=${SOURCE_SQL} AND message_id IS NOT NULL ORDER BY ts DESC,id DESC LIMIT 1
  ) END AS latest_ts
  FROM devices d WHERE d.revoked_at IS NULL`);
 return {devices:devices.length,devices_online:devices.filter(d=>status(d,d.latest_ts,staleAfterSec)==='online').length};
}
const LATEST_ID=`SELECT id FROM measurements WHERE device_id=d.id AND cafe_id=d.cafe_id
 AND data_source=${SOURCE_SQL} AND message_id IS NOT NULL ORDER BY ts DESC,id DESC LIMIT 1`;
const perCafeRows=(db,ids,sql,args)=>selectChunks(db,ids,slice=>[
 slice.map(()=>`SELECT * FROM (${sql})`).join(' UNION ALL '),...slice.flatMap(args)
],5);
const latestRows=(db,ids,source)=>perCafeRows(db,ids,SNAPSHOT_ROWS,id=>[source,id,source]);
const legacyRows=(db,ids,isTest)=>perCafeRows(db,ids,LEGACY_ROWS,id=>[id,isTest]);

async function groupedLive(db,rows,staleAfterSec,ownerObservations) {
 const ids=rows.filter(row=>row.data_mode!=='demo').map(row=>row.id);
 const [rawReal,rawLegacy]=await Promise.all([
  ownerObservations ? ownerObservations.filter(row=>row.data_source==='real') : latestRows(db,ids,'real'),
  legacyRows(db,ids,0)
 ]);
 const real=groupRows(rawReal,row=>row.cafe_id),legacy=groupRows(rawLegacy,row=>row.cafe_id);
 const fallback=ids.filter(id=>!real.has(id)&&!legacy.has(id));
 const [rawSim,rawTest]=await Promise.all([
  ownerObservations ? ownerObservations.filter(row=>row.data_source==='simulated') : latestRows(db,fallback,'simulated'),
  legacyRows(db,fallback,1)
 ]);
 const sim=groupRows(rawSim,row=>row.cafe_id),test=groupRows(rawTest,row=>row.cafe_id);
 const project=(group,id,source)=>snapshotProjection(group.get(id)??[],source,staleAfterSec);
 return rows.map(({id,data_mode})=>data_mode==='demo'?demoLive():liveProjection(
  project(real,id,'real'),legacy.get(id)??[],project(sim,id,'simulated'),test.get(id)??[],staleAfterSec
 ));
}

export async function cafeCatalogue(db,rows,staleAfterSec=30) {
 const summaries=await groupedLive(db,rows,staleAfterSec);
 return rows.map((row,i)=>cafeProjection(row,summaries[i]));
}

export async function ownerCatalogue(db,rows,staleAfterSec=30) {
 const ids=rows.map(row=>row.id);
 const [apps,rawDevices,rawHistory]=await Promise.all([
  selectChunks(db,ids,slice=>[`SELECT id,cafe_id,form,created_at FROM (
   SELECT id,cafe_id,form,created_at,ROW_NUMBER() OVER (PARTITION BY cafe_id ORDER BY created_at,rowid) AS rank
   FROM applications WHERE cafe_id IN (${placeholders(slice)})) WHERE rank=1`,...slice]),
  selectChunks(db,ids,slice=>[`SELECT d.*,CASE WHEN m.id IS NOT NULL THEN json_object(
   'id',m.id,'ts',m.ts,'received_at',m.received_at,'data_source',m.data_source,'observed_people',m.observed_people,
   'occupancy_confidence',m.occupancy_confidence,'noise_rms',m.noise_rms,'noise_dbfs',m.noise_dbfs,
   'noise_db',m.noise_db,'noise_calibrated',m.noise_calibrated) END AS observation
   FROM devices d LEFT JOIN measurements m ON m.id=(${LATEST_ID})
   WHERE d.cafe_id IN (${placeholders(slice)}) AND d.revoked_at IS NULL ORDER BY d.rowid`,...slice]),
  selectChunks(db,ids,slice=>[`SELECT cafe_id,from_status,to_status,note,at FROM status_history
   WHERE cafe_id IN (${placeholders(slice)}) ORDER BY id`,...slice])
 ]);
 const observations=[];
 const projected=rawDevices.map(({observation,...device})=>{
  const reading=parse(observation);
  if(reading)observations.push({...reading,cafe_id:device.cafe_id,connection_status:device.connection_status,
   enabled:device.enabled,revoked_at:device.revoked_at,last_seen_at:device.last_seen_at});
  return deviceProjection(device,reading?.ts,staleAfterSec);
 });
 observations.sort((a,b)=>b.ts.localeCompare(a.ts)||b.id-a.id);
 const [rawPhotos,summaries]=await Promise.all([
  selectChunks(db,apps.map(app=>app.id),slice=>[`SELECT application_id,id,mime,size,position FROM application_photos
   WHERE application_id IN (${placeholders(slice)}) ORDER BY position,rowid`,...slice]),
  groupedLive(db,rows,staleAfterSec,observations)
 ]);
 const appByCafe=new Map(apps.map(app=>[app.cafe_id,app]));
 const photos=groupRows(rawPhotos,row=>row.application_id),history=groupRows(rawHistory,row=>row.cafe_id);
 const devices=groupRows(projected,row=>row.cafe_id);
 return rows.map((row,i)=>{
  const app=appByCafe.get(row.id);
  return ownerSafeView(ownerProjection(row,app,(photos.get(app?.id)??[]).map(({application_id,...photo})=>photo),
   devices.get(row.id)??[],(history.get(row.id)??[]).map(({cafe_id,...entry})=>entry),summaries[i]));
 });
}
