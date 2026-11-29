import {all,batch,fail,first,now,run,sha} from './core.mjs';
import {authorizationAssertion,authorizedBatch} from '../shared/business/write-authorization.mjs';
import {decodeImage} from '../shared/image-validation.mjs';
import {checkRasterIntegrity} from './r2-image-validation.mjs';

export const MAX_UPLOAD = 10_000_000;
export const IMAGE_JSON_LIMIT = Math.ceil(MAX_UPLOAD / 3) * 4 + 2048;
export const r2Enabled = env => env.LS_R2_MEDIA_ENABLED === '1';
export const mediaFrozen = env => env.LS_MEDIA_MAINTENANCE === '1';
export const mediaKey = (cafe,kind,ext) => {
  if (!/^[a-zA-Z0-9_][-a-zA-Z0-9_.:]{0,79}$/.test(cafe)
      || !['cover','gallery','menu','thumbnails'].includes(kind)
      || !['jpg','png','webp'].includes(ext)) throw Error('Invalid media key components');
  return `cafes/${encodeURIComponent(cafe)}/${kind}/v1-${crypto.randomUUID()}.${ext}`;
};
export const managedKey = /^cafes\/[A-Za-z0-9_](?:[A-Za-z0-9_.-]|%3A)*\/(cover|gallery|menu|thumbnails)\/v1-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.(jpg|png|webp)$/;
export const legacyKey = /^media\/v1\/cafes\/[A-Za-z0-9_.:%-]+\/[A-Za-z0-9_.:%-]+\.(jpg|png|webp)$/;
export const unavailable = () => fail(503,'media_unavailable','Image storage temporarily unavailable. Please retry.');
export const assertWritable = env => {if (mediaFrozen(env)) unavailable();};
export function bucket(env) {
  return env.MEDIA_BUCKET || unavailable();
}
export async function r2Call(operation) {
  try { return await operation(); } catch { unavailable(); }
}
export async function uploadLimit(db) {
  return (await first(db,'SELECT upload_bytes FROM r2_media_settings WHERE singleton=1')).upload_bytes;
}
export function decodeUpload(input,max) {
  try {
    const photo=decodeImage(input,max);
    checkRasterIntegrity(photo.buffer,photo);
    return photo;
  }
  catch (e) {
    if (e.message==='image_size') fail(413,'photo_too_large','Image exceeds the upload limit');
    fail(422,'invalid_image','Expected a supported JPEG, PNG or WebP image');
  }
}

export async function ownerScope(db,cafe,user) {
  if (!user) fail(401,'unauthorized','Sign in required');
  if (user.role==='admin' && user.is_super_admin) {
    if (!await first(db,'SELECT id FROM cafes WHERE id=?',cafe)) fail(404,'not_found','Cafe not found');
    return 'admin';
  }
  if (!['owner','admin'].includes(user.role)) fail(403,'forbidden','Owner role required');
  if (!await first(db,'SELECT id FROM cafes WHERE id=? AND owner_id=?',cafe,user.id)) fail(404,'not_found','Cafe not found');
  return 'owner';
}
export function superAssertion(user) {
  return ["SELECT json(CASE WHEN EXISTS(SELECT 1 FROM super_admin_identity WHERE user_id=?) THEN '{}' ELSE 'authorization_changed' END)",user.id];
}
export const ownerAssertion = (cafe,user,scope) => [
  authorizationAssertion(fail,user,cafe,scope),
  ...(scope==='admin'?[superAssertion(user)]:[])
];
export const ownerBatch = (db,cafe,user,scope,entries) => authorizedBatch(
  {batch: statements=>batch(db,statements)},fail,user,cafe,scope,
  [...(scope==='admin'?[superAssertion(user)]:[]),...entries]
);
export const changed = () => ["SELECT json(CASE WHEN changes()=1 THEN '{}' ELSE 'media_conflict' END)"];
export const audit = (cafe,user,action,id) => [
  'INSERT INTO business_audit(id,cafe_id,actor_id,action,entity_id,at) VALUES(?,?,?,?,?,?)',
  crypto.randomUUID(),cafe,user.id,action,id,now()
];

export async function stageObject(env,cafe,kind,photo,assertions=[],overrideKey) {
  const storage=bucket(env);
  const key=overrideKey || mediaKey(cafe,kind,photo.ext), hash=sha(photo.buffer);
  try {
    await batch(env.DB,[...assertions,[
      'INSERT INTO r2_media_objects(object_key,cafe_id,size,sha256,state,created_at) VALUES(?,?,?,?,\'staged\',?)',
      key,cafe,photo.buffer.length,hash,now()
    ]]);
  } catch (e) {
    const message=String(e.message)+' '+String(e.cause?.message);
    if (/r2_media_capacity/.test(message)) fail(409,'media_limit','Image storage limit reached');
    if (/malformed JSON/i.test(message)) fail(409,'access_changed','Authentication or permissions changed. Please retry.');
    throw e;
  }
  // R2 verifies the supplied checksum during PUT. HEAD independently confirms the stored bytes metadata.
  // Leave the reservation on an uncertain R2 write for controlled reconciliation.
  await r2Call(()=>storage.put(key,photo.buffer,{
    sha256:hash,httpMetadata:{contentType:photo.mime},customMetadata:{sha256:hash},storageClass:'Standard'
  }));
  const stored=await r2Call(()=>storage.head(key));
  if (!stored || stored.size!==photo.buffer.length || stored.httpMetadata?.contentType!==photo.mime
      || stored.customMetadata?.sha256!==hash) unavailable();
  return {key,hash,size:photo.buffer.length};
}
export const activate = key => [
  ["UPDATE r2_media_objects SET state='active' WHERE object_key=? AND state='staged'",key],
  changed()
];

export async function deleteRetired(env,key) {
  if (!key) return;
  const db=env.DB;
  const row=await first(db,"SELECT object_key FROM r2_media_objects WHERE object_key=? AND state='retired'",key);
  if (!row) return;
  if (!managedKey.test(key) && !legacyKey.test(key)) unavailable();
  await r2Call(()=>bucket(env).delete(key));
  await run(db,"DELETE FROM r2_media_objects WHERE object_key=? AND state='retired'",key);
}

export async function discardStage(env,key) {
  await run(env.DB,"UPDATE r2_media_objects SET state='retired' WHERE object_key=? AND state='staged'",key);
  await deleteRetired(env,key);
}

async function getObject(env,key,method) {
  if (!managedKey.test(key) && !legacyKey.test(key)) unavailable();
  const object=await r2Call(()=>bucket(env)[method](key));
  return object || unavailable();
}

export const readObject = (env,key) => getObject(env,key,'get');
export const headObject = (env,key) => getObject(env,key,'head');
