import {readMediaUpload,withMediaUpload} from './media-upload.mjs';
import {optimizeUpload} from './media-optimization.mjs';
import {authorizedBatch} from '../shared/business/write-authorization.mjs';
import { readLegacyPhoto,mediaResponse,selectMediaVariant,deliverMedia } from './media.mjs';
import {activate,assertWritable,audit,bucket,changed,decodeUpload,deleteRetired,discardStage,IMAGE_JSON_LIMIT,ownerAssertion,ownerBatch,ownerScope,readObject,r2Enabled,stageObject,unavailable,uploadLimit} from './r2-media.mjs';
import { decodeImage } from '../shared/image-validation.mjs';
import { APIError as HttpError, all, first, run, batch, json, fail, body, now, id, token, sha, credentials, publicUser, guard, session, startSession } from './core.mjs';
import { parseHours, projectToMap } from '../js/live/levels.js';
const DISTRICTS = ['Сүхбаатар', 'Чингэлтэй', 'Баянгол', 'Хан-Уул', 'Баянзүрх', 'Сонгинохайрхан'];
const CATEGORIES = ['Кафе', 'Коворкинг', 'Номын сан'];
const PURPOSES = ['Сурах', 'Ажиллах', 'Найзуудтай', 'Тухтай'];

function validateApplication(input) {
  const details = {};
  const text = (key, max, required = true) => {
    const value = typeof input[key] === 'string' ? input[key].trim() : '';
    if (required && !value) details[key] = 'Энэ талбарыг бөглөнө үү';
    else if (value.length > max) details[key] = `${max} тэмдэгтээс ихгүй`;
    return value;
  };
  const form = {
    cafe_name: text('cafe_name', 80), contact_name: text('contact_name', 80), phone: text('phone', 30), email: text('email', 200),
    district: text('district', 40), category: text('category', 40), address: text('address', 200), hours: text('hours', 20),
    description: text('description', 1000), extra: text('extra', 2000, false)
  };
  if (form.phone && form.phone.replace(/\D/g, '').length < 8) details.phone = '8 оронтой дугаар оруулна уу';
  if (form.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) details.email = 'И-мэйл хаяг буруу байна';
  if (form.district && !DISTRICTS.includes(form.district)) details.district = 'Дүүргээ сонгоно уу';
  if (form.category && !CATEGORIES.includes(form.category)) details.category = 'Төрлөө сонгоно уу';
  if (form.hours && !parseHours(form.hours)) details.hours = 'Цагийг 08:00–22:00 хэлбэрээр оруулна уу';
  form.purposes = Array.isArray(input.purposes) ? [...new Set(input.purposes.filter(p => PURPOSES.includes(p)))] : [];
  form.seats = input.seats == null || input.seats === '' ? null : Number(input.seats);
  if (form.seats != null && (!Number.isInteger(form.seats) || form.seats < 1 || form.seats > 2000)) details.seats = '1–2000 хооронд бүхэл тоо';
  form.lat = Number.isFinite(input.lat) ? input.lat : null;
  form.lng = Number.isFinite(input.lng) ? input.lng : null;
  const photos = Array.isArray(input.photos) ? input.photos : [];
  if (photos.length < 3 || photos.length > 4) details.photos = 'Кафены 3–4 зураг оруулна уу';
  if (Object.keys(details).length) throw new HttpError(422, 'validation_failed', 'Маягтаа шалгана уу', details);
  return { form, photos };
}

export function decodePhoto(dataUrl,maxBytes) {
 try{return decodeImage(dataUrl,maxBytes);}catch(e){throw new HttpError(e.message==='image_size'?413:422,e.message==='image_size'?'photo_too_large':'invalid_photo','Invalid or oversized JPEG, PNG or WebP image');}
}

export async function partner(req,db,user,createUser,limit,env={DB:db}) {
 const p=new URL(req.url).pathname;
 if(p==='/api/v1/applications' && req.method==='POST') {
  limit(`apply:${req.headers.get('cf-connecting-ip')}`,5,3600000);
  assertWritable(env);
  const enabled=r2Enabled(env);
  const submit=async()=>{
   const input=enabled?await readMediaUpload(req,IMAGE_JSON_LIMIT):await body(req,6*1024*1024);
   const {form,photos}=validateApplication(input);
   const max=enabled?await uploadLimit(db):1048576;
   const decoded=photos.map(p=>enabled?decodeUpload(p,max):decodePhoto(p,max));
   if(!enabled) {
    const old=await first(db,'SELECT COUNT(*) n,COALESCE(SUM(length(bytes)),0) bytes FROM photo_bytes');
    if(old.n+decoded.length>1000||old.bytes+decoded.reduce((n,p)=>n+p.buffer.length,0)>50*1024*1024)
     fail(503,'media_budget_exceeded','Legacy image storage budget reached');
   }
   const applicationId=id('app'),cafeId=id('cafe'),claimToken=token('lsc_'),t=now();
   const position=form.lat!=null && form.lng!=null?projectToMap(form.lat,form.lng):{x:null,y:null};
   const entries=[
    [`INSERT INTO cafes(id,name,status,data_mode,category,district,address,lat,lng,map_x,map_y,hours,phone,contact_name,email,description,tags,total_seats,created_at,updated_at,owner_id) VALUES(?,?,'submitted','live',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,cafeId,form.cafe_name,form.category,form.district,form.address,form.lat,form.lng,position.x,position.y,form.hours,form.phone,form.contact_name,form.email,form.description,JSON.stringify(form.purposes),form.seats,t,t,user?.id || null],
    ['INSERT INTO applications(id,cafe_id,claim_token_hash,owner_id,form,created_at) VALUES(?,?,?,?,?,?)',applicationId,cafeId,user?null:sha(claimToken),user?.id || null,JSON.stringify(form),t],
    ["INSERT INTO status_history(cafe_id,to_status,note,at) VALUES(?,'submitted','Хүсэлт илгээгдсэн',?)",cafeId,t]
   ];
   const stagedKeys=[];
   try {
    for(const [i,source] of decoded.entries()) {
     const photo=enabled?await optimizeUpload(env,source,'gallery'):source;
     const photoId=id('pho');
     entries.push(['INSERT INTO application_photos(id,application_id,file,mime,size,position,created_at) VALUES(?,?,?,?,?,?,?)',photoId,applicationId,photoId,photo.mime,photo.buffer.length,i,t]);
     if(enabled) {
      const staged=await stageObject(env,cafeId,'gallery',photo);
      stagedKeys.push(staged.key);
      entries.push(...activate(staged.key),['INSERT INTO media_objects(photo_id,cafe_id,object_key,sha256,created_at) VALUES(?,?,?,?,?)',photoId,cafeId,staged.key,staged.hash,t]);
     } else entries.push(['INSERT INTO photo_bytes(photo_id,bytes) VALUES(?,?)',photoId,photo.buffer]);
    }
    if(user?.role==='user')entries.push(["UPDATE users SET role='owner' WHERE id=?",user.id]);
    if(user)await authorizedBatch({batch:entries=>batch(db,entries)},fail,user,null,'user',entries);else await batch(db,entries);
   } catch(error) {
    for(const key of stagedKeys) await discardStage(env,key);
    throw error;
   }
   return json({application_id:applicationId,cafe_id:cafeId,claim_token:user?null:claimToken,status:'submitted'},201);
  };
  return enabled?withMediaUpload(req,submit):submit();
 }
 if((p==='/api/v1/auth/register-owner' || p==='/api/v1/applications/claim') && req.method==='POST') {
  const x=await body(req);const app=typeof x.claim_token==='string'?await first(db,'SELECT * FROM applications WHERE claim_token_hash=?',sha(x.claim_token)):null;
  if(!app)fail(400,'invalid_claim','Invalid or used claim token');
  if(p.endsWith('/register-owner')){limit(`register:${req.headers.get('cf-connecting-ip')}`,10,3600000);user=await createUser(db,x,'user');}else guard(user); // promotion to owner happens only inside the winning claim batch
  // Serialize claims using conditional writes in one atomic batch; a unique claim
  // reservation prevents two accounts racing the same one-time token.
  await authorizedBatch({batch:entries=>batch(db,entries)},fail,user,null,'user',[
   ['UPDATE applications SET owner_id=?,claim_token_hash=NULL WHERE id=? AND owner_id IS NULL AND claim_token_hash=?',user.id,app.id,app.claim_token_hash],
   ["SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'claim_conflict' END)"],
   ['INSERT INTO claim_reservations(application_id,user_id) VALUES(?,?)',app.id,user.id],
   ['UPDATE cafes SET owner_id=?,updated_at=? WHERE id=?',user.id,now(),app.cafe_id],
   ["UPDATE users SET role=CASE WHEN role='user' THEN 'owner' ELSE role END WHERE id=?",user.id]
  ]);
  const found=await first(db,'SELECT * FROM users WHERE id=?',user.id);
  return json({user:publicUser(found),cafe_id:app.cafe_id},p.endsWith('/register-owner')?201:200,p.endsWith('/register-owner')?{'Set-Cookie':await startSession(db,user.id,req)}:{});
 }
 if(/^\/api\/v1\/files\/photos\/[^/]+$/.test(p) && (
    ['GET','HEAD'].includes(req.method) || (r2Enabled(env)&&['PUT','DELETE'].includes(req.method)))) {
  const photoId=decodeURIComponent(p.split('/').at(-1));
  const authorizedPhoto=async actor=>{
   guard(actor,'owner','admin','user');
   const photo=await first(db,'SELECT p.id,p.mime,p.size,c.id cafe_id,c.owner_id,m.object_key,m.sha256,m.visibility FROM application_photos p JOIN applications a ON a.id=p.application_id JOIN cafes c ON c.id=a.cafe_id LEFT JOIN media_objects m ON m.photo_id=p.id WHERE p.id=?',photoId);
   if(!photo||(actor.role!=='admin'&&photo.owner_id!==actor.id))fail(404,'not_found','Photo not found');
   return photo;
  };
  const photo=await authorizedPhoto(user);
  if(['PUT','DELETE'].includes(req.method)) {
   const scope=await ownerScope(db,photo.cafe_id,user);
   assertWritable(env);
   bucket(env);
   if(await first(db,'SELECT photo_id FROM photo_bytes WHERE photo_id=?',photoId))
    fail(409,'media_pending','Image maintenance is in progress');
   if(!photo.object_key) unavailable();
   if(req.headers.get('if-match')!=='"'+photo.sha256+'"') fail(409,'version_conflict','Supply the current image ETag in If-Match');
   if(req.method==='DELETE') {
    await ownerBatch(db,photo.cafe_id,user,scope,[
     ['DELETE FROM application_photos WHERE id=? AND EXISTS(SELECT 1 FROM media_objects WHERE photo_id=? AND object_key=?)',
      photoId,photoId,photo.object_key],changed(),audit(photo.cafe_id,user,'application.media.delete',photoId)
    ]);
    await deleteRetired(env,photo.object_key);
    return json({deleted:true});
   }
   return withMediaUpload(req,async()=>{
    const input=await readMediaUpload(req,IMAGE_JSON_LIMIT);
    if(Object.keys(input).some(key=>key!=='image')) fail(422,'validation_failed','Invalid image fields');
    const assertions=ownerAssertion(photo.cafe_id,user,scope);
    const uploaded=await optimizeUpload(env,decodeUpload(input.image,await uploadLimit(db)),'gallery',assertions);
    const staged=await stageObject(env,photo.cafe_id,'gallery',uploaded,assertions);
    try {
     await ownerBatch(db,photo.cafe_id,user,scope,[
      ...activate(staged.key),
      ['UPDATE media_objects SET object_key=?,sha256=? WHERE photo_id=? AND object_key=?',
       staged.key,staged.hash,photoId,photo.object_key],changed(),
      ['UPDATE application_photos SET mime=?,size=? WHERE id=?',uploaded.mime,staged.size,photoId],
      audit(photo.cafe_id,user,'application.media.write',photoId)
     ]);
    } catch(error) {
     await discardStage(env,staged.key);
     throw error;
    }
    await deleteRetired(env,photo.object_key);
    return json({id:photoId,url:p},200,{ETag:'"'+staged.hash+'"'});
   });
  }
  if(r2Enabled(env) && new URL(req.url).searchParams.get('variant')==='thumbnail') {
   const variant=await selectMediaVariant(req,env,photo);
   const current=await authorizedPhoto(await session(db,req));
   if(current.object_key!==photo.object_key) fail(404,'not_found','Photo not found');
   return deliverMedia(req,env,null,variant,false);
  }
  let bytes;
  if(!r2Enabled(env)) {
   if(await first(db,'SELECT photo_id FROM photo_bytes WHERE photo_id=?',photoId)) bytes=await readLegacyPhoto(db,photoId,photo);
   else if(!photo.object_key) fail(404,'not_found','Photo not found');
  }
  if(!bytes) {
   if(!photo.object_key) unavailable();
   if(r2Enabled(env) && !await first(db,"SELECT 1 FROM r2_media_objects WHERE object_key=? AND state='active'",photo.object_key)) unavailable();
   const object=await readObject(env,photo.object_key);
   if(object.size!==photo.size) unavailable();
   bytes={body:object.body,size:object.size,etag:'"'+photo.sha256+'"'};
  }
  const current=await authorizedPhoto(await session(db,req));
  if(current.object_key!==photo.object_key||current.mime!==photo.mime)fail(404,'not_found','Photo not found');
  return mediaResponse(req,{...current,visibility:'private'},bytes);
 }
 return null;
}
