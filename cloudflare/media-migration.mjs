import {hasHistoricalMedia} from './historical-cafe-media.mjs';
import {checkRasterIntegrity} from './r2-image-validation.mjs';
import {inspectImage} from '../shared/image-validation.mjs';
import {all,fail,first,now,sha} from './core.mjs';
import {activate,audit,changed,discardStage,legacyKey,managedKey,ownerAssertion,ownerBatch,
  readObject,stageObject,MAX_UPLOAD,unavailable} from './r2-media.mjs';

const inventoryQueries={
  photo:{id:'p.id',select:`SELECT p.id,a.cafe_id,p.mime,p.size,m.object_key,m.sha256,b.photo_id IS NOT NULL AS has_bytes,1 AS ready
    FROM application_photos p JOIN applications a ON a.id=p.application_id
    LEFT JOIN media_objects m ON m.photo_id=p.id LEFT JOIN photo_bytes b ON b.photo_id=p.id`},
  menu:{id:'id',select:`SELECT id,cafe_id,mime,COALESCE(r2_size,size) AS size,object_key,sha256,bytes IS NOT NULL AS has_bytes,ready
    FROM menu_images`},
  historical:{id:'p.id',select:`SELECT p.id,p.cafe_id,p.mime,p.size,p.width,p.height,p.position,p.is_cover,p.sha256,
    COALESCE(h.destination_key,p.object_key) AS object_key,p.object_key AS source_key,p.bytes IS NOT NULL AS has_bytes,p.ready
    FROM cafe_photos p LEFT JOIN r2_media_historical h ON h.photo_id=p.id`},
  cafe:{id:'i.id',select:`SELECT i.id,i.cafe_id,i.mime,r.size,i.object_key,r.sha256,0 AS has_bytes,1 AS ready
    FROM cafe_images i LEFT JOIN r2_media_objects r USING(object_key)`}
};
export const migrationKinds=Object.keys(inventoryQueries);
export async function mediaInventory(db,kind,after,limit=50) {
  if(kind==='historical'&&!await hasHistoricalMedia(db)) return [];
  const {id,select}=inventoryQueries[kind];
  return all(db,`${select} WHERE ${id}>? ORDER BY ${id} LIMIT ?`,after,limit);
}

async function storageBytes(env,key) {
  const object=await readObject(env,key);
  if(object.size>MAX_UPLOAD) fail(422,'invalid_image','Stored image exceeds the maximum size');
  return Buffer.from(await object.arrayBuffer().catch(unavailable));
}
async function sourceBytes(env,kind,row,sourceKey) {
  if(row.has_bytes) {
    const sql={
      photo:'SELECT hex(bytes) AS binary FROM photo_bytes WHERE photo_id=?',
      menu:'SELECT hex(bytes) AS binary FROM menu_images WHERE id=?',
      historical:'SELECT hex(bytes) AS binary FROM cafe_photos WHERE id=?'
    }[kind];
    const source=await first(env.DB,sql,row.id);
    if(!source?.binary) fail(409,'media_conflict','Source changed. Retry inventory.');
    return Buffer.from(source.binary,'hex');
  }
  if(sourceKey) return storageBytes(env,sourceKey);
  fail(422,'source_missing','Image source is missing');
}
function checkSource(row,bytes) {
  let metadata;
  try {
    metadata=inspectImage(bytes,MAX_UPLOAD);
    checkRasterIntegrity(bytes,metadata);
  }
  catch {fail(422,'invalid_image','Invalid legacy raster image');}
  if((row.width!=null&&(row.width!==metadata.width||row.height!==metadata.height)) || bytes.length!==row.size || metadata.mime!==row.mime || (row.sha256 && sha(bytes)!==row.sha256)) {
    fail(422,'integrity_failed','Legacy image metadata or checksum mismatch');
  }
  return {...metadata,buffer:bytes};
}
async function verifyObject(env,row) {
  const ledger=await first(env.DB,"SELECT * FROM r2_media_objects WHERE object_key=? AND state='active'",row.object_key);
  if(!ledger||ledger.cafe_id!==row.cafe_id||ledger.size!==row.size||ledger.sha256!==row.sha256) {
    fail(422,'integrity_failed','Destination metadata mismatch');
  }
  const bytes=await storageBytes(env,row.object_key);
  checkSource(row,bytes);
  return bytes;
}

export async function migrateImage(env,user,kind,imageId,mode) {
  const db=env.DB;
  if(kind==='historical'&&!await hasHistoricalMedia(db)) fail(404,'not_found','Image metadata not found');
  const {id,select}=inventoryQueries[kind];
  const row=await first(db,`${select} WHERE ${id}=?`,imageId);
  if(!row) fail(404,'not_found','Image metadata not found');
  const status=state=>({id:row.id,cafe_id:row.cafe_id,bytes:row.size,status:state});
  if(!row.ready && !row.has_bytes && !row.object_key) return status('no_binary');
  if(!row.ready) fail(422,'media_pending','Unfinished legacy media requires operator review');
  if(row.object_key && managedKey.test(row.object_key)) {
    const destination=await verifyObject(env,row);
    const history=kind==='historical'?{source_key:row.source_key,destination_key:row.object_key}:kind==='cafe'?null:await first(db,
      'SELECT source_key,destination_key FROM r2_media_migration WHERE kind=? AND image_id=?',kind,row.id);
    if(history && history.destination_key!==row.object_key) fail(422,'integrity_failed','Destination reference changed');
    if(row.has_bytes || history?.source_key) {
      const source=await sourceBytes(env,kind,row,history?.source_key);
      if(!source.equals(destination)) fail(422,'integrity_failed','Source and destination differ');
    }
    if(mode==='cleanup' && row.has_bytes) {
      await ownerBatch(db,row.cafe_id,user,'admin',[kind==='photo'
        ? ['DELETE FROM photo_bytes WHERE photo_id=? AND EXISTS(SELECT 1 FROM media_objects WHERE photo_id=? AND object_key=?)',row.id,row.id,row.object_key]
        : kind==='historical'
          ? ['UPDATE cafe_photos SET bytes=NULL WHERE id=? AND EXISTS(SELECT 1 FROM r2_media_historical WHERE photo_id=? AND destination_key=?)',row.id,row.id,row.object_key]
          : ['UPDATE menu_images SET bytes=NULL WHERE id=? AND object_key=?',row.id,row.object_key],changed(),audit(row.cafe_id,user,'media.legacy_cleanup',row.id)]);
      return status('legacy_bytes_removed');
    }
    return status('verified');
  }
  if(row.object_key && !legacyKey.test(row.object_key)) fail(422,'invalid_image','Unknown legacy object layout');
  const photo=checkSource(row,await sourceBytes(env,kind,row,row.object_key));
  if(mode==='dry-run') return status('would_copy');
  if(mode!=='copy') fail(422,'migration_required','Image has no verified R2 reference');

  const staged=await stageObject(env,row.cafe_id,kind==='menu'?'menu':row.is_cover?'cover':'gallery',photo,ownerAssertion(row.cafe_id,user,'admin'));
  try {
    const dest=await storageBytes(env,staged.key);
    if(!photo.buffer.equals(dest)) fail(422,'integrity_failed','Source and destination differ');
    await ownerBatch(db,row.cafe_id,user,'admin',[
      ...activate(staged.key),
      kind==='photo'
       ? [`INSERT INTO media_objects(photo_id,cafe_id,object_key,sha256,created_at) VALUES(?,?,?,?,?)
           ON CONFLICT(photo_id) DO UPDATE SET object_key=excluded.object_key,sha256=excluded.sha256
           WHERE media_objects.object_key IS ?`,row.id,row.cafe_id,staged.key,staged.hash,now(),row.object_key]
       : kind==='historical'
         ? [`INSERT INTO r2_media_historical(photo_id,destination_key) SELECT id,? FROM cafe_photos
             WHERE id=? AND object_key IS ? AND ready=1 AND sha256=?`,staged.key,row.id,row.source_key,staged.hash]
         : ['UPDATE menu_images SET object_key=? WHERE id=? AND object_key IS ?',staged.key,row.id,row.object_key],
      changed(),
      ...(kind==='historical'?[]:[['INSERT INTO r2_media_migration(kind,image_id,source_key,destination_key) VALUES(?,?,?,?)',kind,row.id,row.object_key,staged.key]]),
      audit(row.cafe_id,user,'media.migrate',row.id)
    ]);
  } catch(error) {
    await discardStage(env,staged.key);
    throw error;
  }
  return status('copied_verified');
}
