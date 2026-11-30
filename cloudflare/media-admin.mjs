import {all,body,fail,first,guard,json,now,sha} from './core.mjs';
import {mediaInventory,migrateImage,migrationKinds} from './media-migration.mjs';
import {bucket,deleteRetired,discardStage,legacyKey,managedKey,mediaFrozen,ownerBatch,
  r2Call,r2Enabled} from './r2-media.mjs';

const SETTINGS={
  upload_bytes:10_000_000,cafe_bytes:8_000_000_000,global_bytes:8_000_000_000,warning_percent:100
};
const requireMaintenance=env=>{if(!mediaFrozen(env)) fail(409,'maintenance_required','Freeze media mutations before this operation');};

async function reference(db,key) {
  return first(db,`SELECT 1 AS present FROM cafe_images WHERE object_key=?
    UNION ALL SELECT 1 FROM media_objects WHERE object_key=?
    UNION ALL SELECT 1 FROM menu_images WHERE object_key=?
    UNION ALL SELECT 1 FROM r2_media_historical WHERE destination_key=?
    UNION ALL SELECT 1 FROM r2_media_migration WHERE source_key=? LIMIT 1`,key,key,key,key,key);
}

async function reconcile(env,user,input) {
  if(input.dry_run!==true && input.dry_run!==false) fail(422,'validation_failed','Supply dry_run');
  if(!input.dry_run) {
    requireMaintenance(env);
    await ownerBatch(env.DB,null,user,'admin',[['SELECT 1']]);
  }
  const db=env.DB,dry=input.dry_run;
  const cutoff=new Date(Date.now()-3600_000).toISOString();
  const after=typeof input.after==='string'?input.after:'';
  const pageSize=5;
  const candidates=input.journals===false?[]:await all(db,`SELECT object_key,state FROM r2_media_objects
    WHERE parent_key IS NULL AND object_key>? AND (state='retired' OR (state='staged' AND created_at<?))
    ORDER BY object_key LIMIT ?`,after,cutoff,pageSize);
  const actions=[];
  for(const row of candidates) {
    if(await reference(db,row.object_key)) continue;
    if(!dry) {
      if(row.state==='retired') await deleteRetired(env,row.object_key);
      else await discardStage(env,row.object_key);
    }
    actions.push({key:row.object_key,state:row.state});
  }
  // One bounded list page per invocation. A grace period plus the write freeze
  // protects uncertain writes and concurrent migration copies.
  let cursor;
  if(input.scan===true) {
    const page=await r2Call(()=>bucket(env).list({
      prefix:'cafes/',limit:pageSize,...(typeof input.cursor==='string'?{cursor:input.cursor}:{})
    }));
    for(const obj of page.objects) {
      if(!managedKey.test(obj.key)||obj.uploaded.toISOString()>=cutoff) continue;
      if(await first(db,'SELECT 1 FROM r2_media_objects WHERE object_key=?',obj.key)||await reference(db,obj.key)) continue;
      if(!dry) await r2Call(()=>bucket(env).delete(obj.key));
      actions.push({key:obj.key,state:'untracked'});
    }
    if(page.truncated) cursor=page.cursor;
  }
  if(input.recount===true && !dry) await ownerBatch(db,null,user,'admin',[
    ["DELETE FROM r2_media_usage WHERE scope<>''"],
    ["UPDATE r2_media_usage SET bytes=(SELECT COALESCE(SUM(size),0) FROM r2_media_objects) WHERE scope=''"],
    ['INSERT INTO r2_media_usage(scope,bytes) SELECT cafe_id,SUM(size) FROM r2_media_objects GROUP BY cafe_id']
  ]);
  return {dry_run:dry,actions,after:candidates.length===pageSize?candidates.at(-1).object_key:null,cursor};
}

export async function mediaAdminRoute(req,env,user,limit) {
  const url=new URL(req.url);
  const match=/^\/api\/v1\/admin\/media\/(usage|reconcile|migration|probe)$/.exec(url.pathname);
  if(!match) return null;
  guard(user,'admin');
  if(!user.is_super_admin) fail(403,'super_admin_required','Super Admin required');
  limit('media-admin:'+user.id,120,60000);
  const route=match[1],method=req.method,db=env.DB;
  // The frozen bridge is deployed before Phase 12 migrations.
  const schema=await first(db,`SELECT count(*) AS n FROM sqlite_schema WHERE type='table'
    AND name IN ('r2_media_settings','r2_media_transform_usage','r2_media_historical')`);
  if(schema.n!==3) fail(503,'media_schema_pending','Media migration schema is not installed');
  if(route==='usage' && method==='GET') {
    const settings=await first(db,'SELECT upload_bytes,cafe_bytes,global_bytes,warning_percent FROM r2_media_settings');
    const scopes=await all(db,'SELECT scope,bytes FROM r2_media_usage ORDER BY scope');
    const month=now().slice(0,7);
    const transformations=await first(db,'SELECT attempts FROM r2_media_transform_usage WHERE month=?',month);
    return json({settings,transformations:{month,attempts:transformations?.attempts??0,limit:4000},scopes:scopes.map(entry=>({...entry,
      warning:entry.bytes>=Math.ceil((entry.scope?settings.cafe_bytes:settings.global_bytes)*settings.warning_percent/100)}))});
  }
  if(route==='usage' && method==='PUT') {
    const input=await body(req,2048);
    const entries=Object.entries(input);
    if(!entries.length||entries.some(([key,value])=>!Object.hasOwn(SETTINGS,key)||!Number.isSafeInteger(value)||value<1||value>SETTINGS[key])) {
      fail(422,'validation_failed','Invalid quota settings');
    }
    await ownerBatch(db,null,user,'admin',[[`UPDATE r2_media_settings SET ${entries.map(([key])=>key+'=?').join(',')} WHERE singleton=1`,...entries.map(([,value])=>value)]]);
    return json({updated:true});
  }
  if(route==='reconcile' && method==='POST') return json(await reconcile(env,user,await body(req,4096)));
  if(route==='migration') {
    if(method==='GET') {
      const kind=url.searchParams.get('kind'),after=url.searchParams.get('after')||'';
      if(!migrationKinds.includes(kind)) fail(422,'validation_failed','Invalid image kind');
      const rows=await mediaInventory(db,kind,after);
      return json({rows:rows.map(({object_key,source_key,sha256,...row})=>({...row,storage:!object_key?'legacy':managedKey.test(object_key)?'r2':legacyKey.test(object_key)?'old_r2':'unknown'})),
        after:rows.length===50?rows.at(-1).id:null});
    }
    if(method==='POST') {
      const input=await body(req,4096);
      if(!migrationKinds.includes(input.kind)||typeof input.id!=='string'||!['dry-run','copy','verify','cleanup'].includes(input.mode))
        fail(422,'validation_failed','Invalid migration parameters');
      if(['copy','cleanup'].includes(input.mode)) requireMaintenance(env);
      if(input.mode==='cleanup' && (!r2Enabled(env)||input.confirm!=='permanently-remove-verified-D1-image-bytes'))
        fail(409,'approval_required','Verified cutover and cleanup confirmation are required');
      return json(await migrateImage(env,user,input.kind,input.id,input.mode));
    }
  }
  if(route==='probe' && method==='POST') {
    // No customer input reaches the test key or body.
    await ownerBatch(db,null,user,'admin',[['SELECT 1']]);
    const storage=bucket(env),key='_test/r2-integration/'+crypto.randomUUID();
    const payload=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQVDIGAACuAGcVHqFfAAAAAElFTkSuQmCC','base64');
    const checksum=sha(payload);
    const mime='image/png';
    await r2Call(async()=>{
      try {
        await storage.put(key,payload,{storageClass:'Standard',sha256:checksum,httpMetadata:{contentType:mime}});
        const head=await storage.head(key);
        if(head?.size!==payload.length||head.httpMetadata?.contentType!==mime) throw Error('Probe metadata mismatch');
        const object=await storage.get(key);
        if(!object||sha(new Uint8Array(await object.arrayBuffer()))!==checksum) throw Error('Probe checksum mismatch');
      } finally {
        await storage.delete(key);
      }
      if(await storage.head(key)) throw Error('Probe cleanup failed');
    });
    return json({verified:true});
  }
  fail(405,'method_not_allowed','Method not allowed');
}
