import {SESSION_SELECT} from '../server/services/user-access.mjs';
import {all,fail,first,json,now,session} from './core.mjs';
import {assertCurrentMedia,deliverMedia,hexMedia,mediaResponse} from './media.mjs';
import {ownerScope,r2Enabled,readObject,unavailable} from './r2-media.mjs';

export async function hasHistoricalMedia(db) {
  return !!await first(db,"SELECT name FROM sqlite_schema WHERE type='table' AND name='cafe_photos'");
}

export async function historicalCafeMediaRoute(req,env,user,ctx) {
  const match=/^\/api\/v1\/(owner\/)?cafes\/([^/]+)\/photos(?:\/([^/]+)\/file)?$/.exec(new URL(req.url).pathname);
  if(!match||!['GET','HEAD'].includes(req.method)) return null;
  const [,owner,cafeRaw,photoRaw]=match,cafe=decodeURIComponent(cafeRaw),db=env.DB;
  if(owner) await ownerScope(db,cafe,user);
  else if(!await first(db,"SELECT id FROM cafes WHERE id=? AND status='active'",cafe))
    fail(404,'not_found','Cafe not found');
  const reauthorize=owner ? async()=>ownerScope(db,cafe,await session(db,req)) : undefined;
  if(!await hasHistoricalMedia(db)) fail(404,'not_found','Cafe photos not found');
  if(!photoRaw) {
    const rows=await all(db,`SELECT id,cafe_id,mime,width,height,size,position,is_cover,ready,created_at
      FROM cafe_photos WHERE cafe_id=? AND (?=1 OR ready=1) ORDER BY is_cover DESC,position,id`,cafe,owner?1:0);
    if(reauthorize) await reauthorize();
    return json({photos:rows.map(row=>({...row,is_cover:!!row.is_cover,ready:!!row.ready,
      url:`/api/v1/cafes/${encodeURIComponent(cafe)}/photos/${encodeURIComponent(row.id)}/file`}))});
  }
  const useR2=r2Enabled(env);
  const findPhoto=(verifyActor=false)=>first(db,`SELECT p.id,p.mime,p.size,p.sha256,p.object_key${useR2?',r.object_key AS destination_key':''}
    FROM cafe_photos p
    ${useR2?`LEFT JOIN r2_media_historical h ON h.photo_id=p.id
      LEFT JOIN r2_media_objects r ON r.object_key=h.destination_key AND r.cafe_id=p.cafe_id AND r.sha256=p.sha256 AND r.state='active'`:''}
    WHERE p.cafe_id=? AND p.id=? AND p.ready=1
      ${owner?'':"AND EXISTS(SELECT 1 FROM cafes f WHERE f.id=p.cafe_id AND f.status='active')"}
      ${verifyActor?`AND EXISTS(SELECT 1 FROM (${SESSION_SELECT}) actor JOIN cafes f ON f.id=p.cafe_id
        WHERE (actor.role='admin' AND actor.is_super_admin) OR (actor.role IN ('owner','admin') AND f.owner_id=actor.id))`:''}`,
    cafe,decodeURIComponent(photoRaw),...(verifyActor?[user.session_token_hash,now()]:[]));
  const photo=await findPhoto();
  const confirm=async()=>{
    const current=await findPhoto(!!owner);
    if(!current && reauthorize) await reauthorize();
    assertCurrentMedia(photo,current);
    if(useR2 && current.destination_key!==photo.destination_key) fail(404,'not_found','Image not found');
  };
  if(!photo) fail(404,'not_found','Image not found');
  if(useR2) {
    if(!photo.destination_key) unavailable();
    return deliverMedia(req,env,ctx,{...photo,object_key:photo.destination_key},!owner,confirm);
  }
  const source=await first(db,'SELECT hex(bytes) AS binary FROM cafe_photos WHERE cafe_id=? AND id=? AND bytes IS NOT NULL',cafe,photo.id);
  const value=source?hexMedia(source.binary,photo)
    :photo.object_key?{body:(await readObject(env,photo.object_key)).body,size:photo.size,etag:'"'+photo.sha256+'"'}
    :unavailable();
  await confirm();
  return mediaResponse(req,{...photo,visibility:owner?'private':'public'},value);
}
