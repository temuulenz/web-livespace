import {all,fail,first,json} from './core.mjs';
import {deliverMedia,hexMedia,mediaResponse} from './media.mjs';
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
  if(!await hasHistoricalMedia(db)) fail(404,'not_found','Cafe photos not found');
  if(!photoRaw) {
    const rows=await all(db,`SELECT id,cafe_id,mime,width,height,size,position,is_cover,ready,created_at
      FROM cafe_photos WHERE cafe_id=? AND (?=1 OR ready=1) ORDER BY is_cover DESC,position,id`,cafe,owner?1:0);
    return json({photos:rows.map(row=>({...row,is_cover:!!row.is_cover,ready:!!row.ready,
      url:`/api/v1/cafes/${encodeURIComponent(cafe)}/photos/${encodeURIComponent(row.id)}/file`}))});
  }
  const useR2=r2Enabled(env);
  const photo=await first(db,`SELECT p.id,p.mime,p.size,p.sha256,p.object_key${useR2?',r.object_key AS destination_key':''}
    FROM cafe_photos p
    ${useR2?`LEFT JOIN r2_media_historical h ON h.photo_id=p.id
      LEFT JOIN r2_media_objects r ON r.object_key=h.destination_key AND r.state='active'`:''}
    WHERE p.cafe_id=? AND p.id=? AND p.ready=1`,cafe,decodeURIComponent(photoRaw));
  if(!photo) fail(404,'not_found','Image not found');
  if(useR2) {
    if(!photo.destination_key) unavailable();
    return deliverMedia(req,env,ctx,{...photo,object_key:photo.destination_key},!owner);
  }
  const source=await first(db,'SELECT hex(bytes) AS binary FROM cafe_photos WHERE cafe_id=? AND id=? AND bytes IS NOT NULL',cafe,photo.id);
  const value=source?hexMedia(source.binary,photo)
    :photo.object_key?{body:(await readObject(env,photo.object_key)).body,size:photo.size,etag:'"'+photo.sha256+'"'}
    :unavailable();
  return mediaResponse(req,{...photo,visibility:owner?'private':'public'},value);
}
