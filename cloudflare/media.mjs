import {first,fail,sha} from './core.mjs';
import {headObject,readObject,unavailable} from './r2-media.mjs';

// D1 returns BLOBs as arrays. Response bodies require a binary view.
export function binaryMedia(value,photo={}) {
  const bytes=value instanceof Uint8Array?value:new Uint8Array(value);
  const hash=sha(bytes);
  if(!bytes.length||(photo.size!=null&&bytes.length!==photo.size)||(photo.sha256&&photo.sha256!==hash)) unavailable();
  return {body:bytes,etag:'"'+hash+'"',size:bytes.length};
}

// Query HEX explicitly so D1's transport representation never enters Response.
export function hexMedia(hex,photo={}) {
  return binaryMedia(Buffer.from(hex,'hex'),photo);
}

export async function readLegacyPhoto(db,id,photo) {
  const old=await first(db,'SELECT hex(bytes) AS binary FROM photo_bytes WHERE photo_id=?',id);
  if(!old) fail(404,'not_found','Photo not found');
  return hexMedia(old.binary,photo);
}

function mediaMatches(req,etag) {
  return req.headers.get('if-none-match')?.split(',').some(tag=>{
    const weak=tag.trim().replace(/^W\//,'');
    return weak==='*'||weak===etag;
  });
}

export function mediaResponse(req,photo,value) {
  const publicMedia=photo.visibility==='public';
  const headers={'Content-Type':photo.mime,'X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"default-src 'none'; sandbox",ETag:value.etag,
    'Cache-Control':publicMedia?'public, max-age=0, must-revalidate':'private, no-cache',
    Vary:publicMedia?'Accept-Encoding':'Cookie'};
  if(mediaMatches(req,value.etag)) return new Response(null,{status:304,headers});
  if(req.method!=='HEAD' && !value.body) unavailable();
  if(Number.isSafeInteger(value.size)) headers['Content-Length']=String(value.size);
  return new Response(req.method==='HEAD'?null:value.body,{headers});
}

function cacheRequest(req,key) {
  return new Request(new URL('/api/internal/media-cache/v2/'+sha(key),req.url));
}
export async function invalidateMedia(req,ctx,key) {
  if(key && ctx && globalThis.caches?.default) {
    ctx.waitUntil(caches.default.delete(cacheRequest(req,key)).catch(()=>{}));
  }
}

export async function selectMediaVariant(req,env,photo) {
  if(new URL(req.url).searchParams.get('variant')!=='thumbnail') return photo;
  const thumbnail=photo.object_key&&await first(env.DB,
    "SELECT object_key,size,sha256 FROM r2_media_objects WHERE parent_key=? AND cafe_id=? AND state='active'",photo.object_key,photo.cafe_id);
  if(!thumbnail) fail(404,'not_found','Thumbnail not found');
  return {...thumbnail,mime:'image/webp'};
}

export function assertCurrentMedia(expected,current) {
  if(!current || current.id!==expected.id || current.object_key!==expected.object_key
      || current.sha256!==expected.sha256 || current.mime!==expected.mime)
    fail(404,'not_found','Image not found');
}

async function verifyBeforeDelivery(reauthorize,body) {
  try {await reauthorize();}
  catch(error) {
    // Cache bodies may be teed. Cancellation must not wait on another consumer.
    void body?.cancel().catch(()=>{});
    throw error;
  }
}

// Resolve publication and the active version before accessing shared cache or R2.
export async function deliverMedia(req,env,ctx,photo,isPublic,reauthorize) {
  const descriptor={...photo,visibility:isPublic?'public':'private'};
  const etag='"'+photo.sha256+'"';
  if(mediaMatches(req,etag)) {
    await verifyBeforeDelivery(reauthorize);
    return mediaResponse(req,descriptor,{etag});
  }
  const cache=isPublic && ctx ? globalThis.caches?.default : null;
  const key=cache && cacheRequest(req,photo.object_key,photo.cafe_id);
  const saved=cache && await cache.match(key).catch(()=>null);
  if(saved?.headers.get('etag')===etag && Number(saved.headers.get('content-length'))===photo.size && saved.body) {
    await verifyBeforeDelivery(reauthorize,saved.body);
    return mediaResponse(req,descriptor,{body:saved.body,etag,size:photo.size});
  }
  void saved?.body?.cancel().catch(()=>{});
  const object=await (req.method==='HEAD'?headObject:readObject)(env,photo.object_key);
  if(object.size!==photo.size || object.httpMetadata?.contentType!==photo.mime || object.customMetadata?.sha256!==photo.sha256) {
    void object.body?.cancel().catch(()=>{});
    unavailable();
  }
  await verifyBeforeDelivery(reauthorize,object.body);
  if(cache && req.method==='GET') {
    const cacheable=new Response(object.body,{headers:{
      'Cache-Control':'public, max-age=86400','Content-Type':photo.mime,
      'Content-Length':String(object.size),ETag:etag
    }});
    ctx.waitUntil(cache.put(key,cacheable.clone()).catch(()=>{}));
    return mediaResponse(req,descriptor,{body:cacheable.body,etag,size:object.size});
  }
  return mediaResponse(req,descriptor,{body:object.body,etag,size:object.size});
}
