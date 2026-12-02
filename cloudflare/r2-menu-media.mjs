import {SESSION_SELECT} from '../server/services/user-access.mjs';
import {optimizeUpload} from './media-optimization.mjs';
import {fail,first,id,now,session,sha} from './core.mjs';
import {assertCurrentMedia,deliverMedia,hexMedia,invalidateMedia,mediaResponse,selectMediaVariant} from './media.mjs';
import {activate,assertWritable,audit,bucket,changed,decodeUpload,deleteRetired,discardStage,ownerAssertion,
  ownerBatch,ownerScope,r2Enabled,readObject,unavailable,stageObject,uploadLimit} from './r2-media.mjs';

export async function menuMediaScope(db,cafe,user) {
  if(user?.role!=='admin') return ownerScope(db,cafe,user);
  if(!await first(db,'SELECT id FROM cafes WHERE id=?',cafe)) fail(404,'not_found','Cafe not found');
  return 'manage';
}

export async function readMenuMedia(req,env,ctx,cafe,product,user,scope) {
  const isPublic=!scope;
  if(!isPublic) await menuMediaScope(env.DB,cafe,user);
  const useR2=r2Enabled(env);
  const findImage=(verifyActor=false)=>first(env.DB,`SELECT i.id,i.mime,i.sha256,i.object_key,i.cafe_id,i.size AS legacy_size${useR2?',r.size':''}
    FROM menu_items p JOIN cafes f ON f.id=p.cafe_id
    JOIN menu_categories c ON c.id=p.category_id AND c.cafe_id=p.cafe_id
    JOIN menu_images i ON i.id=p.image_ref AND i.cafe_id=p.cafe_id AND i.ready=1
    ${useR2?"LEFT JOIN r2_media_objects r ON r.object_key=i.object_key AND r.cafe_id=i.cafe_id AND r.sha256=i.sha256 AND r.state='active'":''}
    WHERE p.cafe_id=? AND p.id=? AND ${isPublic
    ? "f.status='active' AND p.published=1 AND p.archived=0 AND c.published=1"
    : verifyActor ? `EXISTS(SELECT 1 FROM (${SESSION_SELECT}) actor WHERE ${scope==='admin/'
       ? "actor.role='admin' AND actor.is_super_admin"
       : "actor.role='admin' OR (actor.role='owner' AND actor.id=f.owner_id)"})`
       : user.role==='admin' ? '1=1' : 'f.owner_id=?'}`,
    cafe,product,...(verifyActor?[user.session_token_hash,now()]:!isPublic&&user.role!=='admin'?[user.id]:[]));
  const row=await findImage();
  if(!row) fail(404,'not_found','Image not found');
  const reauthorize=async()=>{
    const current=await findImage(!isPublic);
    if(!current && !isPublic) {
      const actor=await session(env.DB,req);
      if(scope==='admin/' && !(actor?.role==='admin' && actor.is_super_admin)) fail(403,'forbidden','Permission denied');
      await menuMediaScope(env.DB,cafe,actor);
    }
    assertCurrentMedia(row,current);
    if(useR2 && !current.size) fail(404,'not_found','Image not found');
  };
  if(!useR2) {
    const source=await first(env.DB,'SELECT hex(bytes) AS binary FROM menu_images WHERE id=? AND cafe_id=? AND bytes IS NOT NULL',row.id,cafe);
    const value=source?hexMedia(source.binary,{...row,size:row.legacy_size})
      :row.object_key?{body:(await readObject(env,row.object_key)).body,size:row.legacy_size,etag:'"'+row.sha256+'"'}
      :unavailable();
    await reauthorize();
    return mediaResponse(req,{...row,visibility:isPublic?'public':'private'},value);
  }
  if(!row.size) unavailable();
  return deliverMedia(req,env,ctx,await selectMediaVariant(req,env,row),isPublic,reauthorize);
}

export async function mutateMenuMedia(req,env,ctx,menu,cafe,product,user,scope,input) {
  assertWritable(env);
  bucket(env);
  const db=env.DB;
  const item=await first(db,`SELECT p.*,i.object_key,i.bytes IS NOT NULL AS legacy_bytes FROM menu_items p
    LEFT JOIN menu_images i ON i.id=p.image_ref AND i.cafe_id=p.cafe_id
    WHERE p.cafe_id=? AND p.id=?`,cafe,product);
  if(!item) fail(404,'not_found','Menu entity not found');
  if(item.legacy_bytes) fail(409,'media_pending','Image maintenance is in progress');
  const replacing=req.method==='PUT';
  if(Object.keys(input).some(k=>!(replacing?['image','version']:['version']).includes(k))||input.version!==item.version) {
    fail(409,'version_conflict','Supply current product version and image');
  }
  let image,staged;
  if(replacing) {
    const assertions=ownerAssertion(cafe,user,scope);
    const photo=await optimizeUpload(env,decodeUpload(input.image,await uploadLimit(db)),'menu',assertions);
    const hash=sha(photo.buffer);
    image=await first(db,`SELECT i.id FROM menu_images i JOIN r2_media_objects r USING(object_key)
      WHERE i.cafe_id=? AND i.sha256=? AND i.ready=1 AND r.state='active'
        AND EXISTS(SELECT 1 FROM r2_media_objects t WHERE t.parent_key=r.object_key AND t.state='active')`,cafe,hash);
    if(!image) {
      staged=await stageObject(env,cafe,'menu',photo,assertions);
      image={id:id('image'),photo};
    }
  }
  const entries=[];
  if(staged) entries.push(...activate(staged.key),[
    `INSERT INTO menu_images(id,cafe_id,mime,size,sha256,created_at,object_key,ready,r2_size)
      VALUES(?,?,?,?,?,?,?,1,?)`,image.id,cafe,image.photo.mime,Math.min(staged.size,1048576),
    staged.hash,now(),staged.key,staged.size
  ]);
  entries.push([
    'UPDATE menu_items SET image_ref=?,version=version+1,updated_at=? WHERE cafe_id=? AND id=? AND version=?',
    image?.id??null,now(),cafe,product,item.version
  ],changed(),audit(cafe,user,replacing?'products.image':'products.image.remove',product));
  if(item.image_ref && item.image_ref!==image?.id) entries.push([
    `DELETE FROM menu_images WHERE cafe_id=? AND id=?
      AND NOT EXISTS(SELECT 1 FROM menu_items WHERE cafe_id=? AND image_ref=?)`,
    cafe,item.image_ref,cafe,item.image_ref
  ]);
  try {await ownerBatch(db,cafe,user,scope,entries);}
  catch(error) {
    if(staged) await discardStage(env,staged.key);
    if(/menu_images\.cafe_id|menu_image_reference/.test(error.message)) fail(409,'media_conflict','Image changed. Please retry.');
    throw error;
  }
  menu.invalidate(cafe);
  if(item.image_ref!==image?.id) {
    await invalidateMedia(req,ctx,item.object_key);
    await deleteRetired(env,item.object_key);
  }
  return first(db,'SELECT * FROM menu_items WHERE cafe_id=? AND id=?',cafe,product);
}
