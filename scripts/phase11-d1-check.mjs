import {createPromotionService} from '../shared/business/promotions.mjs';
import {databaseReady} from '../shared/readiness.mjs';
import {createReviewService} from '../shared/business/reviews.mjs';
import {reconcileCafeRatings} from '../shared/business/reviews-reconcile.mjs';
import {createInventoryService} from '../shared/business/inventory.mjs';
// Real local workerd D1 metadata + optional local R2. No remote bindings.
import {mkdtemp,readFile,readdir,writeFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {getPlatformProxy,unstable_splitSqlQuery} from 'wrangler';
import assert from 'node:assert/strict';
import {createMenuService} from '../shared/business/menu.mjs';
import sharp from 'sharp';
import {menuRoute} from '../cloudflare/menu.mjs';
import {mediaAdminRoute} from '../cloudflare/media-admin.mjs';
import {error,session,sha} from '../cloudflare/core.mjs';
import {d1Metrics} from '../cloudflare/resources.mjs';
import {SUPER_ADMIN_EMAIL} from '../server/services/user-access.mjs';
import {businessSqlError} from '../shared/business/sql-errors.mjs';
const dir=await mkdtemp(join(tmpdir(),'livespace-business-d1-'));
const original=JSON.parse(await readFile('wrangler.jsonc','utf8'));
const config=join(dir,'wrangler.json');
await writeFile(config,JSON.stringify({name:'livespace-business-local',compatibility_date:original.compatibility_date,compatibility_flags:['nodejs_compat'],d1_databases:[{binding:'DB',database_name:'isolated',database_id:'local-only'}],r2_buckets:[{binding:'MEDIA_BUCKET',bucket_name:'isolated-menu-images'}]}));
const proxy=await getPlatformProxy({configPath:config,persist:false,remoteBindings:false});
try{
 const db=proxy.env.DB;for(const name of (await readdir('cloudflare/migrations')).sort())for(const query of unstable_splitSqlQuery(await readFile('cloudflare/migrations/'+name,'utf8')))await db.prepare(query).run();
 const fail=(status,code,message)=>{throw Object.assign(new Error(message),{status,code});},id=p=>p+'_'+crypto.randomUUID();let observed=[];
 const record=r=>{observed.push({rows_read:r.meta.rows_read,rows_written:r.meta.rows_written});return r;};
 const sql={first:async(q,...a)=>record(await db.prepare(q).bind(...a).all()).results[0]||null,all:async(q,...a)=>record(await db.prepare(q).bind(...a).all()).results,batch:async entries=>{try{const results=await db.batch(entries.map(([q,...a])=>db.prepare(q).bind(...a)));results.forEach(record);return results;}catch(e){businessSqlError(e,fail);}}};
 await sql.batch([["INSERT INTO users(id,email,password_hash,name,role,created_at) VALUES('owner','local@example.invalid','unused','','owner','2026-01-01')"],["INSERT INTO cafes(id,name,owner_id,status,data_mode,created_at,updated_at) VALUES('fixture','Isolated','owner','active','demo','2026-01-01','2026-01-01')"]]);
 const user={id:'owner',role:'owner'},menu=createMenuService({sql,fail,id});
 const category=await menu.create('fixture','categories',{name:'Cat',published:true},user);
 const revoked=createMenuService({sql:{...sql,batch:async entries=>{await db.prepare("UPDATE cafes SET owner_id=NULL WHERE id='fixture'").run();return sql.batch(entries);}},fail,id});
 await assert.rejects(revoked.create('fixture','categories',{name:'Denied stale owner'},user),{status:409,code:'access_changed'});
 assert.equal((await sql.first("SELECT count(*) n FROM menu_categories WHERE name='Denied stale owner'")).n,0);
 await db.prepare("UPDATE cafes SET owner_id='owner' WHERE id='fixture'").run();
 const measurements={};
 async function measure(name,fn){observed=[];const value=await fn();measurements[name]={statements:observed.length,rows_read:observed.reduce((n,x)=>n+x.rows_read,0),rows_written:observed.reduce((n,x)=>n+x.rows_written,0)};return value;}
 let p=await measure('product_create',()=>menu.create('fixture','products',{category_id:category.id,name:'Item',base_price:5000,published:true},user));
 for(let i=0;i<29;i++)await menu.create('fixture','products',{category_id:category.id,name:'Fixture '+i,base_price:5000,published:true},user);
 await measure('cold_menu_30_products',()=>menu.publicMenu('fixture'));
 await measure('warm_menu_30_products',()=>menu.publicMenu('fixture'));
 p=await measure('product_update',()=>menu.update('fixture','products',p.id,{version:p.version,name:'Changed'},user));
 const updates=await Promise.allSettled(['A','B'].map(name=>menu.update('fixture','products',p.id,{version:p.version,name},user)));assert.equal(updates.filter(x=>x.status==='fulfilled').length,1);assert.equal(updates.find(x=>x.status==='rejected').reason.code,'version_conflict');
 // Inject failure after the entity write. D1 batch must roll back entity+audit.
 await db.prepare("CREATE TRIGGER injected_failure BEFORE INSERT ON business_audit WHEN NEW.action='products.update' BEGIN SELECT RAISE(ABORT,'injected_failure'); END").run();
 p=await menu.get('fixture','products',p.id,user);await assert.rejects(menu.update('fixture','products',p.id,{version:p.version,name:'must rollback'},user));assert.equal((await menu.get('fixture','products',p.id,user)).name,p.name);await db.prepare('DROP TRIGGER injected_failure').run();
 const fixture=await readFile('tests/fixtures/upload-valid.jpg');
 const photo=bytes=>'data:image/jpeg;base64,'+bytes.toString('base64');
 const replacement=await sharp(fixture).resize(64,64).jpeg().toBuffer();
 const bucket=proxy.env.MEDIA_BUCKET;
 const env={...proxy.env,LS_R2_MEDIA_ENABLED:'1',IMAGES:{input(stream){
  return {transform({width,height,fit}){
   assert.equal(fit,'scale-down');
   return {async output({format,quality,anim}){
    assert.equal(format,'image/webp');
    assert.equal(anim,false);
    const input=Buffer.from(await new Response(stream).arrayBuffer());
    const bytes=await sharp(input).resize(width,height,{fit:'inside',withoutEnlargement:true}).webp({quality}).toBuffer();
    return {response:()=>new Response(bytes,{headers:{'Content-Type':format}})};
   }};
  }};
 }}};
 await sql.batch([
  ["INSERT INTO users(id,email,password_hash,role,created_at) VALUES('other','other@example.invalid','unused','owner','2026-01-01')"],
  ["INSERT INTO users(id,email,password_hash,role,created_at) VALUES('root',?,'unused','admin','2026-01-01')",SUPER_ADMIN_EMAIL],
  ["INSERT INTO super_admin_identity VALUES (1,'root','2026-01-01')"],
  ["INSERT INTO sessions(token_hash,user_id,created_at,expires_at,user_auth_version) SELECT ?,id,'2026-01-01','2099-01-01',auth_version FROM users WHERE id=?",sha('fixture-owner'),'owner'],
  ["INSERT INTO sessions(token_hash,user_id,created_at,expires_at,user_auth_version) SELECT ?,id,'2026-01-01','2099-01-01',auth_version FROM users WHERE id=?",sha('fixture-other'),'other'],
  ["INSERT INTO sessions(token_hash,user_id,created_at,expires_at,user_auth_version) SELECT ?,id,'2026-01-01','2099-01-01',auth_version FROM users WHERE id=?",sha('fixture-root'),'root']
 ]);
 const imagePath='/api/v1/owner/cafes/fixture/menu/products/'+p.id+'/image';
 const reconcilePath='/api/v1/admin/media/reconcile';
 async function mediaRequest(path,method,actor,input,bindings=env) {
  const req=new Request('https://local.invalid'+path,{method,headers:{Cookie:'ls_session=fixture-'+actor,
   ...(input?{'Content-Type':'application/json'}:{})},body:input?JSON.stringify(input):undefined});
  try {
   const response=path===reconcilePath
    ? await mediaAdminRoute(req,bindings,await session(db,req),()=>{})
    : await menuRoute(req,bindings,()=>{});
   assert.ok(response);
   return response;
  } catch(e) {
   if(!e.status) throw e;
   return error(e);
  }
 }
 async function upload(bytes) {
  const response=await mediaRequest(imagePath,'PUT','owner',{version:p.version,image:photo(bytes)});
  assert.equal(response.status,200,await response.clone().text());
  return (await response.json()).item;
 }
 const mediaRows=state=>sql.all('SELECT * FROM r2_media_objects WHERE state=? ORDER BY parent_key IS NOT NULL',state);
 async function checkObject(row) {
  const object=await bucket.get(row.object_key);
  assert.ok(object);
  assert.equal(object.size,row.size);
  assert.equal(object.httpMetadata.contentType,'image/webp');
  assert.equal(object.customMetadata.sha256,row.sha256);
  const bytes=Buffer.from(await object.arrayBuffer());
  assert.equal(sha(bytes),row.sha256);
  return bytes;
 }
 async function checkQuota(rows) {
  const bytes=rows.reduce((sum,row)=>sum+row.size,0);
  for(const scope of ['','fixture'])
   assert.equal((await sql.first('SELECT bytes FROM r2_media_usage WHERE scope=?',scope))?.bytes??0,bytes);
 }
 p=await upload(fixture);
 const active=await mediaRows('active');
 assert.equal(active.length,2);
 const activeBytes=await checkObject(active[0]);
 const activeBefore=await sql.first('SELECT image_ref,version FROM menu_items WHERE id=?',p.id);
 let puts=0;
 const faulty={...env,MEDIA_BUCKET:{async put(...args){
  const result=await bucket.put(...args);
  if(++puts===2) throw Error('ambiguous local R2 put');
  return result;
 },head:key=>bucket.head(key)}};
 const failed=await mediaRequest(imagePath,'PUT','owner',{version:p.version,image:photo(replacement)},faulty);
 assert.equal(puts,2);
 assert.equal(failed.status,503);
 assert.equal((await failed.json()).error.code,'media_unavailable');
 assert.deepEqual(await sql.first('SELECT image_ref,version FROM menu_items WHERE id=?',p.id),activeBefore);
 assert.deepEqual(await checkObject(active[0]),activeBytes);
 const staged=await mediaRows('staged');
 assert.equal(staged.length,2);
 assert.equal(staged[1].parent_key,staged[0].object_key);
 for(const row of staged) await checkObject(row);
 await checkQuota([...active,...staged]);
 await sql.batch([["UPDATE r2_media_objects SET created_at='2020-01-01' WHERE state='staged'"]]);
 const frozen={...env,LS_MEDIA_MAINTENANCE:'1'};
 assert.equal((await mediaRequest(reconcilePath,'POST','owner',{dry_run:false},frozen)).status,403);
 assert.equal((await mediaRequest(reconcilePath,'POST','root',{dry_run:false})).status,409);
 for(const dry_run of [true,false]) {
  const response=await mediaRequest(reconcilePath,'POST','root',{dry_run},frozen);
  assert.equal(response.status,200);
  assert.deepEqual((await response.json()).actions,[{key:staged[0].object_key,state:'staged'}]);
  for(const row of staged) assert.equal(!!await bucket.head(row.object_key),dry_run);
 }
 assert.deepEqual(await mediaRows('staged'),[]);
 await checkQuota(active);
 const before={...d1Metrics};
 p=await upload(replacement);
 measurements.r2_image_upload_and_attach={statements:d1Metrics.queries-before.queries,
  rows_read:d1Metrics.rowsRead-before.rowsRead,rows_written:d1Metrics.rowsWritten-before.rowsWritten};
 const attached=await sql.first('SELECT * FROM menu_images WHERE id=?',p.image_ref);
 assert.equal(attached.bytes,null);
 assert.equal((await sql.first('SELECT COUNT(*) n FROM menu_images WHERE bytes IS NOT NULL')).n,0);
 const current=await mediaRows('active');
 assert.equal(current.length,2);
 assert.equal(attached.object_key,current[0].object_key);
 assert.equal(current[1].parent_key,attached.object_key);
 assert.equal(attached.sha256,current[0].sha256);
 assert.equal(attached.r2_size,current[0].size);
 await checkQuota(current);
 for(const row of active) assert.equal(await bucket.head(row.object_key),null);
 for(const [index,suffix] of ['', '?variant=thumbnail'].entries()) {
  const response=await mediaRequest(imagePath+suffix,'GET','owner');
  assert.equal(response.status,200);
  assert.equal(response.headers.get('Content-Type'),'image/webp');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),await checkObject(current[index]));
 }
 assert.equal((await mediaRequest(imagePath,'GET','other')).status,404);
 assert.equal((await mediaRequest(imagePath,'PUT','other',{version:p.version,image:photo(fixture)})).status,404);
 assert.equal((await mediaRequest(imagePath.replace('/fixture/','/other/'),'GET','owner')).status,404);
 assert.equal((await sql.first('SELECT image_ref FROM menu_items WHERE id=?',p.id)).image_ref,p.image_ref);
 await checkQuota(current);
 const inventory=createInventoryService({sql,fail,id});
 const request={idempotency_key:'initial-stock',updates:[{product_id:p.id,version:0,reason:'restock',mode:'quantity',quantity:10,low_stock_threshold:2}]};
 await measure('inventory_create',()=>inventory.mutate('fixture',request,user));
 await measure('inventory_duplicate',()=>inventory.mutate('fixture',request,user));
 await measure('inventory_decrement',()=>inventory.mutate('fixture',{idempotency_key:'decrement',updates:[{product_id:p.id,version:1,delta:-1,reason:'manual_adjustment'}]},user));
 await measure('inventory_public_snapshot',()=>inventory.snapshot('fixture'));
 const stockRace=await Promise.allSettled(['stock-race-a','stock-race-b'].map(key=>inventory.mutate('fixture',{idempotency_key:key,updates:[{product_id:p.id,version:2,delta:-1,reason:'waste'}]},user)));
 assert.equal(stockRace.filter(x=>x.status==='fulfilled').length,1);assert.equal(stockRace.find(x=>x.status==='rejected').reason.code,'version_conflict');
 const stockBefore=(await inventory.list('fixture',{},user)).items[0];
 await db.prepare("CREATE TRIGGER injected_stock_failure BEFORE INSERT ON inventory_movements BEGIN SELECT RAISE(ABORT,'injected_stock_failure'); END").run();
 await assert.rejects(inventory.mutate('fixture',{idempotency_key:'stock-rollback',updates:[{product_id:p.id,version:stockBefore.version,quantity:999,reason:'correction'}]},user));
 assert.equal((await inventory.list('fixture',{},user)).items[0].quantity,stockBefore.quantity);assert.equal(await sql.first("SELECT request_id FROM inventory_receipts WHERE request_id='stock-rollback'"),null);await db.prepare('DROP TRIGGER injected_stock_failure').run();
 const reviews=createReviewService({sql,fail,id});
 let review=await measure('review_create',()=>reviews.create('fixture',{taste:5,service:4,comfort:3,value:2,study:1,comment:'Local only'},user));
 review=await measure('review_edit',()=>reviews.edit('fixture',review.id,{version:review.version,taste:3},user));
 await measure('rating_summary_cold',()=>reviews.summary('fixture'));
 await measure('rating_summary_warm',()=>reviews.summary('fixture'));
 const administrator={id:'local-admin',role:'admin'};
 await sql.batch([["INSERT INTO users(id,email,password_hash,name,role,created_at) VALUES('local-admin','local-admin@example.invalid','unused','','admin','2026-01-01')"]]);
 review=await measure('review_hide',()=>reviews.moderate('fixture',review.id,{version:review.version,action:'hide',reason:'Local moderation fixture'},administrator));
 assert.equal((await reviews.summary('fixture')).review_count,0);
 await measure('rating_reconciliation',()=>reconcileCafeRatings({sql,fail,id},'fixture',administrator));
 review=await reviews.moderate('fixture',review.id,{version:review.version,action:'restore',reason:'Local restoration fixture'},administrator);assert.equal((await reviews.summary('fixture')).review_count,1);
 const reviewRace=await Promise.allSettled([reviews.edit('fixture',review.id,{version:review.version,study:5},user),reviews.moderate('fixture',review.id,{version:review.version,action:'hide',reason:'Local race fixture'},administrator)]);
 assert.equal(reviewRace.filter(x=>x.status==='fulfilled').length,1);assert.equal(reviewRace.find(x=>x.status==='rejected').reason.code,'version_conflict');
 const persistedReview=await reviews.mine('fixture',user),persistedRating=await reviews.summary('fixture');assert.equal(persistedRating.review_count,persistedReview.status==='visible'?1:0);if(persistedReview.status==='visible')assert.equal(persistedRating.overall_average,persistedReview.overall_rating);
 const promotions=createPromotionService({sql,fail,id,clock:()=> '2026-11-18T00:30:00.000Z'});
 const promotion=await measure('promotion_create',()=>promotions.save('fixture',{title:'Local only',type:'product_discount',discount_kind:'percentage',discount_value:20,starts_at:'2026-11-17T00:00:00Z',ends_at:'2026-11-21T00:00:00Z',product_ids:[p.id],published:true},user));
 await measure('promotion_public_list',()=>promotions.list('fixture',{},null,true));
 const preview=await measure('promotion_preview',()=>promotions.preview('fixture',{product_id:p.id,promotion_id:promotion.id},user));assert.equal(preview.resulting_price,4000);
 assert.equal(await databaseReady({first:q=>sql.first(q)}),true);
 const plans={};for(const [name,query,args] of [['public_join','SELECT p.* FROM menu_items p JOIN menu_categories c ON c.id=p.category_id AND c.cafe_id=p.cafe_id WHERE p.cafe_id=? AND p.published=1 AND p.archived=0 AND c.published=1 ORDER BY p.display_order,p.id LIMIT 101',['fixture']],['image_lookup','SELECT * FROM menu_images WHERE cafe_id=? AND sha256=?',['fixture','hash']]])plans[name]=(await db.prepare('EXPLAIN QUERY PLAN '+query).bind(...args).all()).results;
 const report={source:'disposable local workerd D1 meta (includes index and trigger work); local R2',measurements,plans,checks:{transaction_authorization_race:true,version_race:true,inventory_version_race:true,inventory_movement_rollback:true,review_moderation_race:true,batch_rollback:true,r2_ambiguous_put_recovery:true,r2_no_blob:true,tenant_isolation:true},promotion_rules:true,provider_billing:false};
 await mkdir('.artifacts',{recursive:true});await writeFile('.artifacts/phase11-menu-d1.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
}finally{await proxy.dispose();await rm(dir,{recursive:true,force:true});}
