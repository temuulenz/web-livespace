import {SESSION_SELECT} from '../server/services/user-access.mjs';
import {readMediaUpload,withMediaUpload} from './media-upload.mjs';
import {optimizeUpload} from './media-optimization.mjs';
import {all,body,fail,first,id,json,now,session,sha} from './core.mjs';
import {assertCurrentMedia,deliverMedia,invalidateMedia,selectMediaVariant} from './media.mjs';
import {activate,assertWritable,audit,bucket,changed,decodeUpload,deleteRetired,discardStage,
  IMAGE_JSON_LIMIT,ownerAssertion,ownerBatch,ownerScope,r2Enabled,stageObject,uploadLimit} from './r2-media.mjs';

export async function cafeMediaRoute(req,env,user,ctx,limit) {
  const match=/^\/api\/v1\/(owner\/|admin\/)?cafes\/([^/]+)\/images(?:\/(cover|gallery)(?:\/([^/]+))?)?$/.exec(new URL(req.url).pathname);
  if(!match) return null;
  const [,scopeName,cafeRaw,kind,imageRaw]=match;
  const cafe=decodeURIComponent(cafeRaw),imageId=imageRaw && decodeURIComponent(imageRaw);
  const db=env.DB,m=req.method;
  if(!r2Enabled(env) || (kind==='cover' && imageId)) fail(404,'not_found','Image not found');
  const read=m==='GET'||m==='HEAD';
  const visible=scopeName || await first(db,"SELECT id FROM cafes WHERE id=? AND status='active'",cafe);
  if(!visible) fail(404,'not_found','Cafe not found');
  const privateScope=actor=>{
    if(scopeName==='admin/' && !(actor?.role==='admin' && actor.is_super_admin)) fail(403,'forbidden','Permission denied');
    return ownerScope(db,cafe,actor);
  };
  const scope=scopeName && await privateScope(user);
  const reauthorize=scopeName ? async()=>privateScope(await session(db,req)) : undefined;
  const base='/api/v1/'+(scopeName||'')+'cafes/'+encodeURIComponent(cafe)+'/images';
  if(read && (!kind || (kind==='gallery'&&!imageId))) {
    const images=await all(db,`SELECT i.id,i.kind,i.position,i.mime,i.object_key
      FROM cafe_images i JOIN r2_media_objects r ON r.object_key=i.object_key AND r.cafe_id=i.cafe_id
      WHERE r.state='active' AND i.cafe_id=? AND (? IS NULL OR i.kind=?) ORDER BY i.kind,i.position,i.id`,cafe,kind??null,kind??null);
    if(reauthorize) await reauthorize();
    return json({images:images.map(({object_key,...i})=>({...i,version:sha(object_key),url:base+'/'+i.kind+(i.kind==='gallery'?'/'+i.id:'')}))});
  }
  const findImage=(verifyActor=false)=>first(db,`SELECT i.*,r.sha256,r.size FROM cafe_images i
    JOIN r2_media_objects r ON r.object_key=i.object_key AND r.cafe_id=i.cafe_id
    WHERE r.state='active' AND i.cafe_id=? AND i.kind=? AND (? IS NULL OR i.id=?)
      ${!scopeName?"AND EXISTS(SELECT 1 FROM cafes f WHERE f.id=i.cafe_id AND f.status='active')":''}
      ${verifyActor?`AND EXISTS(SELECT 1 FROM (${SESSION_SELECT}) actor JOIN cafes f ON f.id=i.cafe_id
        WHERE ${scopeName==='admin/'?"actor.role='admin' AND actor.is_super_admin":
          "(actor.role='admin' AND actor.is_super_admin) OR (actor.role IN ('owner','admin') AND f.owner_id=actor.id)"})`:''}`,
    cafe,kind,imageId??null,imageId??null,...(verifyActor?[user.session_token_hash,now()]:[]));
  const current=kind && (kind==='cover' || imageId) && await findImage();
  if(read) {
    if(!current) fail(404,'not_found','Image not found');
    return deliverMedia(req,env,ctx,await selectMediaVariant(req,env,current),!scopeName,async()=>{
      const latest=await findImage(!!scopeName);
      if(!latest && reauthorize) await reauthorize();
      assertCurrentMedia(current,latest);
    });
  }
  if(!scope || !kind || !['POST','PUT','DELETE'].includes(m)
    || (m==='POST' && (kind!=='gallery'||imageId))
    || (kind==='gallery' && m!=='POST' && !imageId)) fail(405,'method_not_allowed','Method not allowed');
  limit('cafe-media:'+user.id,30,60000);
  assertWritable(env);
  bucket(env);
  const mutate=async()=>{
    const input=m==='DELETE'?await body(req,2048):await readMediaUpload(req,IMAGE_JSON_LIMIT);
    if(Object.keys(input).some(k=>!(m==='DELETE'?['version']:['image','position','version']).includes(k))
      || (input.position!==undefined && (!Number.isSafeInteger(input.position)||input.position<0||input.position>100000))) {
      fail(422,'validation_failed','Invalid image fields');
    }
    if(!current && (m==='DELETE'||(kind==='gallery'&&m==='PUT'))) fail(404,'not_found','Image not found');
    if((current && input.version!==sha(current.object_key))||(!current && input.version!==undefined)) fail(409,'version_conflict','Supply the current image version');
    if(m==='DELETE') {
      await ownerBatch(db,cafe,user,scope,[
        ['DELETE FROM cafe_images WHERE cafe_id=? AND id=? AND object_key=?',cafe,current.id,current.object_key],
        changed(),audit(cafe,user,'cafe.media.delete',current.id)
      ]);
      await invalidateMedia(req,ctx,current.object_key);
      await deleteRetired(env,current.object_key);
      return json({deleted:true});
    }
    const assertions=ownerAssertion(cafe,user,scope);
    const photo=await optimizeUpload(env,decodeUpload(input.image,await uploadLimit(db)),kind,assertions);
    const staged=await stageObject(env,cafe,kind,photo,assertions);
    const image=current?.id || id('photo'),position=input.position??current?.position??0;
    try {
      await ownerBatch(db,cafe,user,scope,[
        ...activate(staged.key),
        current
          ? ['UPDATE cafe_images SET mime=?,position=?,object_key=?,updated_at=? WHERE id=? AND cafe_id=? AND object_key=?',
              photo.mime,position,staged.key,now(),image,cafe,current.object_key]
          : ['INSERT INTO cafe_images(id,cafe_id,kind,position,mime,object_key,updated_at) VALUES(?,?,?,?,?,?,?)',
              image,cafe,kind,position,photo.mime,staged.key,now()],
        changed(),audit(cafe,user,'cafe.media.write',image)
      ]);
    } catch(error) {
      await discardStage(env,staged.key);
      if(/cafe_images\.cafe_id/.test(error.message)) fail(409,'version_conflict','Image changed. Please retry.');
      throw error;
    }
    await invalidateMedia(req,ctx,current?.object_key);
    await deleteRetired(env,current?.object_key);
    return json({image:{id:image,kind,position,mime:photo.mime,version:sha(staged.key),
      url:base+'/'+kind+(kind==='gallery'?'/'+image:'')}},current?200:201);
  };
  return m==='DELETE'?mutate():withMediaUpload(req,mutate);
}
