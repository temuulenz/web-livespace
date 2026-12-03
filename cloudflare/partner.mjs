import {SESSION_SELECT} from '../server/services/user-access.mjs';
import {readMediaUpload,withMediaUpload} from './media-upload.mjs';
import {optimizeUpload} from './media-optimization.mjs';
import {authorizedBatch} from '../shared/business/write-authorization.mjs';
import { assertCurrentMedia,readLegacyPhoto,mediaResponse,selectMediaVariant,deliverMedia } from './media.mjs';
import {activate,assertWritable,audit,bucket,changed,decodeUpload,deleteRetired,discardStage,IMAGE_JSON_LIMIT,ownerAssertion,ownerBatch,ownerScope,readObject,r2Enabled,stageObject,unavailable,uploadLimit} from './r2-media.mjs';
import { decodeImage } from '../shared/image-validation.mjs';
import { APIError as HttpError, first, batch, json, fail, body, now, id, token, sha, publicUser, guard, session, startSession } from './core.mjs';
import { APPLICATION_PHOTO_LIMIT, validateApplication } from '../shared/partnership.mjs';

export function decodePhoto(dataUrl,maxBytes) {
 try{return decodeImage(dataUrl,maxBytes);}catch(e){throw new HttpError(e.message==='image_size'?413:422,e.message==='image_size'?'photo_too_large':'invalid_photo','Invalid or oversized JPEG, PNG or WebP image');}
}

export async function partner(req,db,user,createUser,limit,env={DB:db},admit) {
 const p=new URL(req.url).pathname;
 if(p==='/api/v1/applications' && req.method==='POST') {
  limit(`apply:${req.headers.get('cf-connecting-ip')}`,5,3600000);
  assertWritable(env);
  const enabled=r2Enabled(env);
  const submit=async()=>{
   const input=enabled?await readMediaUpload(req,IMAGE_JSON_LIMIT):await body(req,6*1024*1024);
   const {form,photos,location}=validateApplication(input,fail);
   const max=enabled?await uploadLimit(db):1048576;
   const decoded=photos.map(p=>enabled?decodeUpload(p,max):decodePhoto(p,max));
   if(!enabled) {
    const old=await first(db,'SELECT COUNT(*) n,COALESCE(SUM(length(bytes)),0) bytes FROM photo_bytes');
    if(old.n+decoded.length>1000||old.bytes+decoded.reduce((n,p)=>n+p.buffer.length,0)>50*1024*1024)
     fail(503,'media_budget_exceeded','Legacy image storage budget reached');
   }
   const applicationId=id('app'),cafeId=id('cafe'),claimToken=token('lsc_'),t=now();
   const entries=[
    [`INSERT INTO cafes(id,name,status,data_mode,category,district,address,lat,lng,map_x,map_y,hours,phone,contact_name,email,description,tags,total_seats,created_at,updated_at,owner_id) VALUES(?,?,'submitted','live',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,cafeId,form.cafe_name,form.category,form.district,form.address,form.lat,form.lng,location.map_x??null,location.map_y??null,form.hours,form.phone,form.contact_name,form.email,form.description,JSON.stringify(form.purposes),form.seats,t,t,user?.id || null],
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
  const processUpload=()=>enabled?withMediaUpload(req,submit):submit();
  return admit?admit('applications',processUpload):processUpload();
 }
 if((p==='/api/v1/auth/register-owner' || p==='/api/v1/applications/claim') && req.method==='POST') {
  const registering=p.endsWith('/register-owner');
  if(registering) {
   if(env.LS_OWNER_SELF_REGISTRATION_ENABLED!=='1')fail(403,'registration_disabled','Contact LiveSpace to create an owner account');
   limit(`register:${req.headers.get('cf-connecting-ip')}`,10,3600000);
  }else guard(user);
  const x=await body(req);
  const app=typeof x.claim_token==='string' && x.claim_token.startsWith('lsc_')
   ?await first(db,'SELECT * FROM applications WHERE claim_token_hash=?',sha(x.claim_token)):null;
  if(!app)fail(400,'invalid_claim','Invalid or used claim token');
  const claim=actor=>[
   ['UPDATE applications SET owner_id=?,claim_token_hash=NULL WHERE id=? AND owner_id IS NULL AND claim_token_hash=? AND EXISTS(SELECT 1 FROM cafes WHERE id=? AND owner_id IS NULL)',actor.id,app.id,app.claim_token_hash,app.cafe_id],
   ["SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'claim_conflict' END)"],
   ['INSERT INTO claim_reservations(application_id,user_id) VALUES(?,?)',app.id,actor.id],
   ['UPDATE cafes SET owner_id=?,updated_at=? WHERE id=?',actor.id,now(),app.cafe_id]
  ];
  if(registering){
   const owner=await createUser(db,x,'owner',claim);
   return json({user:publicUser(owner),cafe_id:app.cafe_id},201,{'Set-Cookie':await startSession(db,owner.id,req)});
  }
  await authorizedBatch({batch:entries=>batch(db,entries)},fail,user,null,'user',[
   ...claim(user),["UPDATE users SET role='owner' WHERE id=? AND role='user'",user.id]
  ]);
  const found=await first(db,'SELECT * FROM users WHERE id=?',user.id);
  return json({user:publicUser(found),cafe_id:app.cafe_id});
 }
 const append=/^\/api\/v1\/owner\/cafes\/([^/]+)\/application-photos$/.exec(p);
 if(append && req.method==='POST') {
  guard(user,'owner','admin');
  const cafeId=decodeURIComponent(append[1]);
  const app=await first(db,`SELECT a.id FROM applications a JOIN cafes c ON c.id=a.cafe_id
   WHERE c.id=? AND c.owner_id=? ORDER BY a.created_at,a.id LIMIT 1`,cafeId,user.id);
  if(!app)fail(404,'not_found','Application not found');
  limit(`application-photo:${user.id}`,15,60000);
  assertWritable(env);
  if(!r2Enabled(env))unavailable();
  bucket(env);
  const count=()=>first(db,'SELECT COUNT(*) total,COALESCE(MAX(position),-1) last FROM application_photos WHERE application_id=?',app.id);
  const photoLimit=()=>fail(409,'photo_limit','An application can have at most four photos');
  if((await count()).total>=APPLICATION_PHOTO_LIMIT)photoLimit();
  return withMediaUpload(req,async()=>{
   const input=await readMediaUpload(req,IMAGE_JSON_LIMIT);
   if(Object.keys(input).some(key=>key!=='image'))fail(422,'validation_failed','Invalid image fields');
   const assertions=ownerAssertion(cafeId,user,'owner');
   const photo=await optimizeUpload(env,decodeUpload(input.image,await uploadLimit(db)),'gallery',assertions);
   const staged=await stageObject(env,cafeId,'gallery',photo,assertions);
   const photoId=id('pho'),t=now();
   let position;
   try{
    const [,insert]=await ownerBatch(db,cafeId,user,'owner',[
     [`INSERT INTO application_photos(id,application_id,file,mime,size,position,created_at)
        SELECT ?,?,?,?,?,COALESCE(MAX(position),-1)+1,? FROM application_photos WHERE application_id=? HAVING COUNT(*)<? RETURNING position`,
      photoId,app.id,photoId,photo.mime,staged.size,t,app.id,APPLICATION_PHOTO_LIMIT],
     changed(),...activate(staged.key),
     ["INSERT INTO media_objects(photo_id,cafe_id,object_key,sha256,visibility,created_at) VALUES(?,?,?,?,'private',?)",
      photoId,cafeId,staged.key,staged.hash,t],
     audit(cafeId,user,'application.media.write',photoId)
    ]);
    position=insert.results[0].position;
   }catch(error){
    await discardStage(env,staged.key);
    if(error.code==='access_changed' && (await count()).total>=APPLICATION_PHOTO_LIMIT)photoLimit();
    throw error;
   }
   return json({id:photoId,mime:photo.mime,size:staged.size,position,url:`/api/v1/files/photos/${photoId}`},
    201,{ETag:'"'+staged.hash+'"'});
  });
 }
 if(/^\/api\/v1\/files\/photos\/[^/]+$/.test(p) && (
    ['GET','HEAD'].includes(req.method) || (r2Enabled(env)&&['PUT','DELETE'].includes(req.method)))) {
  const photoId=decodeURIComponent(p.split('/').at(-1));
  const useR2=r2Enabled(env);
  const authorizedPhoto=async (actor,recheck=false)=>{
   guard(actor,'owner','admin','user');
   const photo=await first(db,`SELECT p.id,p.mime,p.size,c.id cafe_id,c.owner_id,m.object_key,m.sha256
      ${useR2?',r.object_key AS active_key':''}
     FROM application_photos p JOIN applications a ON a.id=p.application_id JOIN cafes c ON c.id=a.cafe_id
     LEFT JOIN media_objects m ON m.photo_id=p.id
     ${useR2?"LEFT JOIN r2_media_objects r ON r.object_key=m.object_key AND r.cafe_id=c.id AND r.state='active' AND r.sha256=m.sha256":''}
     WHERE p.id=? ${recheck?`AND EXISTS(SELECT 1 FROM (${SESSION_SELECT}) current_actor
       WHERE current_actor.role='admin' OR (current_actor.role IN ('owner','user') AND c.owner_id=current_actor.id))`:''}`,
     photoId,...(recheck?[actor.session_token_hash,now()]:[]));
   if(!photo || (!recheck && actor.role!=='admin' && photo.owner_id!==actor.id)) {
    if(recheck) guard(await session(db,req),'owner','admin','user');
    fail(404,'not_found','Photo not found');
   }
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
  const confirm=async()=>{
   const current=await authorizedPhoto(user,true);
   assertCurrentMedia(photo,current);
   if(current.cafe_id!==photo.cafe_id || (useR2 && !current.active_key)) fail(404,'not_found','Photo not found');
  };
  if(useR2) {
   if(!photo.active_key) unavailable();
   return deliverMedia(req,env,null,await selectMediaVariant(req,env,photo),false,confirm);
  }
  let bytes;
  if(await first(db,'SELECT photo_id FROM photo_bytes WHERE photo_id=?',photoId)) bytes=await readLegacyPhoto(db,photoId,photo);
  else if(!photo.object_key) fail(404,'not_found','Photo not found');
  else {
   const object=await readObject(env,photo.object_key);
   if(object.size!==photo.size) unavailable();
   bytes={body:object.body,size:object.size,etag:'"'+photo.sha256+'"'};
  }
  await confirm();
  return mediaResponse(req,{...photo,visibility:'private'},bytes);
 }
 return null;
}
