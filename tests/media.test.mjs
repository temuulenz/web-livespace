import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {getPlatformProxy,unstable_dev} from 'wrangler';
import {decodeImage,inspectImage} from '../shared/image-validation.mjs';
import {run,first,error,sha,session} from '../cloudflare/core.mjs';
import {menuRoute} from '../cloudflare/menu.mjs';
import {partner} from '../cloudflare/partner.mjs';
import {cafeMediaRoute} from '../cloudflare/cafe-media.mjs';
import {mediaAdminRoute} from '../cloudflare/media-admin.mjs';
import {stageObject,discardStage,mediaKey} from '../cloudflare/r2-media.mjs';

const jpeg=await readFile(new URL('fixtures/upload-valid.jpg',import.meta.url));
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQVDIGAACuAGcVHqFfAAAAAElFTkSuQmCC','base64');
const image=(bytes=jpeg,mime='image/jpeg')=>'data:'+mime+';base64,'+bytes.toString('base64');
const photo={...inspectImage(jpeg),buffer:jpeg};
const clock='2026-01-01T00:00:00.000Z';
const cookies={owner:'owner-session',other:'other-session',root:'root-session',admin:'admin-session'};
let env,proxy,dir;
const waitUntil=[];
const ctx={waitUntil(task){waitUntil.push(task);}};
const limit=()=>{};

async function request(path,method='GET',input,actor,override=env,headers={}) {
  const req=new Request('https://local.example/api/v1'+path,{method,
    headers:{...headers,...(actor?{cookie:'ls_session='+cookies[actor]}:{}),
      ...(input?{'content-type':'application/json'}:{})},
    ...(input?{body:JSON.stringify(input)}:{})});
  try {
    const menu=await menuRoute(req,override,limit,ctx);
    if(menu) return menu;
    const user=await session(override.DB,req);
    return await mediaAdminRoute(req,override,user,limit)
      || await cafeMediaRoute(req,override,user,ctx,limit)
      || await partner(req,override.DB,user,null,limit,override)
      || new Response(null,{status:404});
  } catch(e) {return error(e);}
}
async function data(response,status=200) {
  const value=await response.json();
  assert.equal(response.status,status,JSON.stringify(value));
  return value;
}
async function usage(scope='') {
  return (await first(env.DB,'SELECT bytes FROM r2_media_usage WHERE scope=?',scope))?.bytes||0;
}
const gallery='/owner/cafes/a/images/gallery',cover='/owner/cafes/a/images/cover';
const menu='/owner/cafes/a/menu/products/product/image',publicMenu='/cafes/a/menu/products/product/image';
const failR2=methods=>({...env,MEDIA_BUCKET:new Proxy(env.MEDIA_BUCKET,{get(target,key) {
  if(methods.includes(key)) return async()=>{throw Error('binding failure');};
  const value=Reflect.get(target,key);
  return typeof value==='function'?value.bind(target):value;
}})});

before(async()=>{
  dir=await mkdtemp(join(tmpdir(),'livespace-r2-test-'));
  execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','d1','migrations','apply',
    'livespace','--local','--persist-to',dir],{stdio:'pipe',env:{...process.env,WRANGLER_SEND_METRICS:'false'}});
  const {d1_databases,r2_buckets,compatibility_date}=JSON.parse(await readFile('wrangler.jsonc','utf8'));
  const config=join(dir,'bindings.json');
  await writeFile(config,JSON.stringify({name:'livespace',d1_databases,r2_buckets,compatibility_date}));
  proxy=await getPlatformProxy({configPath:config,persist:{path:join(dir,'v3')},remoteBindings:false});
  env={...proxy.env,LS_R2_MEDIA_ENABLED:'1',LS_MEDIA_MAINTENANCE:'0'};
  for(const [actor,key] of Object.entries(cookies)) {
    await run(env.DB,'INSERT INTO users(id,email,password_hash,name,role,created_at) VALUES(?,?,?,?,?,?)',
      actor,actor==='root'?'temuulenbayarjargal@icloud.com':actor+'@example.com','fixture',actor,
      ['root','admin'].includes(actor)?'admin':'owner',clock);
    if(actor==='root') await run(env.DB,'INSERT INTO super_admin_identity VALUES(1,?,?)',actor,clock);
    await run(env.DB,`INSERT INTO sessions(token_hash,user_id,created_at,expires_at,authenticated_at,user_auth_version)
      VALUES(?,?,?,?,?,?)`,sha(key),actor,clock,'2099-01-01T00:00:00.000Z',clock,actor==='root'?1:0);
  }
  for(const [cafe,owner] of [['a','owner'],['b','other']]) {
    await run(env.DB,'INSERT INTO cafes(id,name,owner_id,status,created_at,updated_at) VALUES(?,?,?,\'active\',?,?)',cafe,cafe,owner,clock,clock);
  }
  await run(env.DB,"INSERT INTO menu_categories(id,cafe_id,name,published,created_at,updated_at) VALUES('cat','a','Coffee',1,?,?)",clock,clock);
  await run(env.DB,"INSERT INTO menu_items(id,cafe_id,category_id,name,base_price,published,created_at,updated_at) VALUES('product','a','cat','Coffee',5,1,?,?)",clock,clock);
});
after(async()=>{
  await Promise.all(waitUntil);
  await proxy?.dispose();
  if(dir) await rm(dir,{recursive:true,force:true});
});

test('raster validation rejects MIME spoofing, truncated and executable inputs',()=>{
  assert.equal(inspectImage(jpeg).mime,'image/jpeg');
  for(const input of [jpeg.subarray(0,jpeg.length-2),Buffer.from('<svg onload="alert(1)"/>'),Buffer.from('MZ executable')])
    assert.throws(()=>inspectImage(input));
  assert.throws(()=>decodeImage(image(jpeg,'image/png'),1048576));
  assert.throws(()=>inspectImage(jpeg,10));
  assert.throws(()=>mediaKey('../escape','gallery','jpg'));
  assert.throws(()=>mediaKey('a','gallery','html'));
});

test('cover and gallery mutations preserve IDs, enforce permissions and clean up replaced objects',async()=>{
  assert.equal((await request(cover,'PUT',{image:image()},'other')).status,404);
  assert.equal((await request('/admin/cafes/a/images/cover','PUT',{image:image()},'admin')).status,403);
  assert.equal((await request('/admin/media/usage','GET',null,'owner')).status,403);
  assert.equal((await request(cover,'PUT',{image:image(jpeg,'image/png')},'owner')).status,422);
  const damaged=Buffer.from(png);
  damaged[46]^=1;
  assert.equal((await request(cover,'PUT',{image:image(damaged,'image/png')},'owner')).status,422);
  const {image:created}=await data(await request(cover,'PUT',{image:image()},'owner'),201);
  const publicCover='/cafes/a/images/cover';
  const before=await request(publicCover);
  assert.equal(before.headers.get('content-type'),'image/jpeg');
  assert.equal(Number(before.headers.get('content-length')),jpeg.length);
  assert.equal(before.headers.get('cache-control'),'public, max-age=0, must-revalidate');
  assert.deepEqual(Buffer.from(await before.arrayBuffer()),jpeg);
  const oldKey=(await first(env.DB,'SELECT object_key FROM cafe_images WHERE id=?',created.id)).object_key;
  const {image:updated}=await data(await request('/admin/cafes/a/images/cover','PUT',{
    image:image(png,'image/png'),version:created.version
  },'root'));
  assert.equal(updated.id,created.id);
  assert.notEqual(updated.version,created.version);
  assert.equal(await env.MEDIA_BUCKET.head(oldKey),null);
  const newer=await request(publicCover,'GET',null,null,env,{'if-none-match':before.headers.get('etag')});
  assert.equal(newer.status,200);
  assert.deepEqual(Buffer.from(await newer.arrayBuffer()),png);
  const conditional=await request(publicCover,'GET',null,null,env,{'if-none-match':'W/'+newer.headers.get('etag')});
  assert.equal(conditional.status,304);
  const {image:g}=await data(await request(gallery,'POST',{image:image(),position:7},'owner'),201);
  assert.equal((await data(await request('/cafes/a/images/gallery'))).images[0].position,7);
  assert.equal((await request('/owner/cafes/b/images/gallery/'+g.id,'DELETE',{version:g.version},'other')).status,404);
  await data(await request(g.url.slice('/api/v1'.length),'DELETE',{version:g.version},'owner'));
  assert.equal((await request('/cafes/a/images/gallery/'+g.id)).status,404);
  await data(await request(cover,'DELETE',{version:updated.version},'owner'));
  assert.equal(await usage(),0);
});

test('menu URLs stay stable, public cache follows publication and version, and private reads bypass it',async()=>{
  const cache=new Map();
  const saved=globalThis.caches;
  globalThis.caches={default:{
    async match(req){return cache.get(req.url)?.clone();},
    async put(req,res){cache.set(req.url,new Response(await res.arrayBuffer(),res));},
    async delete(req){return cache.delete(req.url);}
  }};
  try {
    let response=await request(menu,'PUT',{version:1,image:image()},'owner');
    let item=(await data(response)).item;
    response=await request(publicMenu);
    assert.equal(response.status,200);
    const etag=response.headers.get('etag');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),jpeg);
    await Promise.all(waitUntil.splice(0));
    const outage=failR2(['get']);
    assert.equal((await request(publicMenu,'GET',null,null,outage)).status,200);
    assert.equal((await request(menu,'GET',null,'owner',outage)).status,503);
    assert.equal((await request(menu,'GET',null,'other')).status,404);
    assert.equal((await request(menu,'GET',null,'root')).headers.get('cache-control'),'private, no-cache');
    await run(env.DB,"UPDATE menu_items SET published=0 WHERE id='product'");
    assert.equal((await request(publicMenu,'GET',null,null,outage)).status,404);
    await run(env.DB,"UPDATE menu_items SET published=1 WHERE id='product'");
    item=(await data(await request(menu,'PUT',{version:item.version,image:image(png,'image/png')},'owner'))).item;
    const newer=await request(publicMenu,'GET',null,null,env,{'if-none-match':etag});
    assert.equal(newer.status,200);
    assert.equal(newer.headers.get('content-type'),'image/png');
    await Promise.all(waitUntil.splice(0));
    await data(await request(menu,'DELETE',{version:item.version},'owner'));
    assert.equal((await request(publicMenu,'GET',null,null,outage)).status,404);
    assert.equal(await usage(),0);
  } finally {globalThis.caches=saved;}
});

test('D1 reservations enforce concurrent cafe/global quotas and reconciliation repairs accounting',async()=>{
  const size=jpeg.length;
  await data(await request('/admin/media/usage','PUT',{cafe_bytes:size,global_bytes:size*2},'root'));
  const attempts=await Promise.allSettled([stageObject(env,'a','gallery',photo),stageObject(env,'a','gallery',photo)]);
  const successful=attempts.filter(x=>x.status==='fulfilled');
  assert.equal(successful.length,1);
  assert.equal(attempts.find(x=>x.status==='rejected').reason.code,'media_limit');
  const b=await stageObject(env,'b','gallery',photo);
  await assert.rejects(stageObject(env,'c','gallery',photo),{code:'media_limit'});
  assert.equal(await usage(),size*2);
  const report=await data(await request('/admin/media/usage','GET',null,'root'));
  assert.equal(report.scopes.find(x=>x.scope==='').warning,true);
  for(const staged of [successful[0].value,b]) await discardStage(env,staged.key);
  await run(env.DB,"UPDATE r2_media_usage SET bytes=5 WHERE scope=''");
  await data(await request('/admin/media/reconcile','POST',{dry_run:false,recount:true},'root',{...env,LS_MEDIA_MAINTENANCE:'1'}));
  assert.equal(await usage(),0);
  await data(await request('/admin/media/usage','PUT',{cafe_bytes:100000000,global_bytes:8000000000},'root'));
});

test('failed PUT and permanent DELETE are isolated, and journals can be retried',async()=>{
  assert.equal((await request(cover,'PUT',{image:image()},'owner',failR2(['put']))).status,503);
  assert.equal((await request('/cafes/a/images/cover')).status,404);
  await run(env.DB,"UPDATE r2_media_objects SET created_at=? WHERE state='staged'",clock);
  const {image:created}=await data(await request(cover,'PUT',{image:image()},'owner'),201);
  assert.equal((await request(cover,'DELETE',{version:created.version},'owner',failR2(['delete']))).status,503);
  assert.equal((await request('/cafes/a/images/cover')).status,404);
  assert.equal((await request('/cafes/a/menu')).status,200);
  assert.equal(await usage(),2*jpeg.length);
  const dry=await data(await request('/admin/media/reconcile','POST',{dry_run:true,scan:true},'root'));
  assert.deepEqual(dry.actions.map(x=>x.state).sort(),['retired','staged']);
  assert.equal(await usage(),2*jpeg.length);
  await data(await request('/admin/media/reconcile','POST',{dry_run:false},'root',{...env,LS_MEDIA_MAINTENANCE:'1'}));
  assert.equal(await usage(),0);
});

test('migration dry-run, copy, resume, verify and cleanup preserve legacy references and bytes until approval',async()=>{
  const db=env.DB,legacy={...env,LS_R2_MEDIA_ENABLED:'0'},frozen={...legacy,LS_MEDIA_MAINTENANCE:'1'};
  const apply=await data(await request('/applications','POST',{
    cafe_name:'Fixture',contact_name:'Owner',phone:'88000000',email:'fixture@example.com',
    district:'Сүхбаатар',category:'Кафе',address:'Street',hours:'00:00–23:59',description:'Test',
    photos:[image(),image(),image()]
  },'owner',legacy),201);
  const item=await first(db,"SELECT version FROM menu_items WHERE id='product'");
  await data(await request(menu,'PUT',{version:item.version,image:image()},'owner',legacy));
  const photos=(await data(await request('/admin/media/migration?kind=photo','GET',null,'root',frozen))).rows;
  assert.equal(photos.length,3);
  const modes=async (mode,kind,id,override=frozen,confirm)=>request('/admin/media/migration','POST',{mode,kind,id,confirm},'root',override);
  const menuId=(await first(db,"SELECT image_ref FROM menu_items WHERE id='product'")).image_ref;
  const rows=[...photos.map(x=>['photo',x.id]),['menu',menuId]];
  for(const [kind,id] of rows) assert.equal((await data(await modes('dry-run',kind,id))).status,'would_copy');
  assert.equal(await usage(),0);
  const report=join(dir,'migration-dry-run.jsonl');
  const http=createServer(async (incoming,outgoing)=>{
    try {
      let payload='';
      for await(const chunk of incoming) payload+=chunk;
      const response=await request(incoming.url.slice('/api/v1'.length),incoming.method,
        payload?JSON.parse(payload):undefined,'root',frozen);
      outgoing.writeHead(response.status,Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch(error) {outgoing.writeHead(500).end(String(error));}
  });
  await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));
  try {
    const child=spawn(process.execPath,['scripts/media-migrate.mjs','dry-run',
      'http://127.0.0.1:'+http.address().port,report],{stdio:['pipe','ignore','pipe']});
    child.stdin.end('ls_session='+cookies.root);
    let stderr='';
    child.stderr.on('data',chunk=>{stderr+=chunk;});
    const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
    assert.equal(code,0,stderr);
    const rows=(await readFile(report,'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(rows.at(-1).totals,{would_copy:4});
    assert.equal(rows.at(-1).copyBytes,4*jpeg.length);
    assert.equal(rows.at(-1).projectedLimitsExceeded,false);
  } finally {await new Promise((resolve,reject)=>http.close(error=>error?reject(error):resolve()));}
  for(const [kind,id] of rows) {
    assert.equal((await data(await modes('copy',kind,id))).status,'copied_verified');
    assert.equal((await data(await modes('copy',kind,id))).status,'verified');
    assert.equal((await data(await modes('verify',kind,id))).status,'verified');
  }
  assert.equal(await usage(),4*jpeg.length);
  const original=await first(db,'SELECT position FROM application_photos WHERE id=?',photos[0].id);
  assert.ok(Number.isInteger(original.position));
  const privateURL='/files/photos/'+photos[0].id;
  assert.equal((await request(privateURL,'GET',null,'owner')).status,200);
  assert.equal((await request(privateURL)).status,401);
  assert.equal((await request(privateURL,'GET',null,'other')).status,404);
  assert.equal((await request(privateURL,'GET',null,'owner',failR2(['get']))).status,503);
  assert.equal((await request(publicMenu)).status,200);
  const activeFrozen={...env,LS_MEDIA_MAINTENANCE:'1'};
  assert.equal((await modes('cleanup','photo',photos[0].id,activeFrozen)).status,409);
  for(const [kind,id] of rows) {
    assert.equal((await data(await modes('cleanup',kind,id,activeFrozen,'permanently-remove-verified-D1-image-bytes'))).status,'legacy_bytes_removed');
  }
  assert.equal((await request(privateURL,'GET',null,'owner')).status,200);
  assert.equal((await first(db,'SELECT count(*) n FROM photo_bytes')).n,0);
  assert.equal((await first(db,"SELECT image_ref FROM menu_items WHERE id='product'")).image_ref,menuId);
  assert.equal((await first(db,'SELECT id FROM cafes WHERE id=?',apply.cafe_id)).id,apply.cafe_id);
  const etag=(await request(privateURL,'GET',null,'owner')).headers.get('etag');
  const replacement=await request(privateURL,'PUT',{image:image(png,'image/png')},'owner',env,{'if-match':etag});
  await data(replacement);
  assert.equal((await request(privateURL,'GET',null,'owner')).headers.get('content-type'),'image/png');
  await data(await request(privateURL,'DELETE',null,'owner',env,{'if-match':replacement.headers.get('etag')}));
  assert.equal((await request(privateURL,'GET',null,'owner')).status,404);
  await data(await request('/admin/media/probe','POST',{},'root'));
  assert.equal((await env.MEDIA_BUCKET.list({prefix:'_test/r2-integration/'})).objects.length,0);
});

test('the actual local Worker serves strict R2 media on existing URLs',async()=>{
  const item=await first(env.DB,"SELECT version FROM menu_items WHERE id='product'");
  await Promise.all(waitUntil.splice(0));
  await proxy.dispose();
  proxy=null;
  const worker=await unstable_dev('cloudflare/worker.mjs',{
    config:'wrangler.jsonc',port:0,local:true,persistTo:dir,logLevel:'error',
    vars:{LS_R2_MEDIA_ENABLED:'1'},experimental:{disableExperimentalWarning:true,watch:false,showInteractiveDevSession:false}
  });
  try {
    const path='http://'+worker.address+':'+worker.port+'/api/v1';
    const credentials={cookie:'ls_session='+cookies.owner};
    const segment=Buffer.alloc(60004);
    segment.writeUInt16BE(0xffe2);
    segment.writeUInt16BE(60002,2);
    // JPEG application metadata segments can exercise the R2 path above D1's former limit.
    const large=Buffer.concat([jpeg.subarray(0,2),...Array(18).fill(segment),jpeg.subarray(2)]);
    assert.ok(large.length>1048576);
    const replacement=await fetch(path+menu,{method:'PUT',headers:{...credentials,'content-type':'application/json'},
      body:JSON.stringify({image:image(large),version:item.version})});
    const updated=(await data(replacement)).item;
    const media=await fetch(path+publicMenu);
    assert.equal(media.status,200);
    assert.equal(Number(media.headers.get('content-length')),large.length);
    assert.deepEqual(Buffer.from(await media.arrayBuffer()),large);
    const revalidated=await fetch(path+publicMenu,{headers:{'if-none-match':media.headers.get('etag')}});
    assert.equal(revalidated.status,304);
    await data(await fetch(path+menu,{method:'DELETE',headers:{...credentials,'content-type':'application/json'},
      body:JSON.stringify({version:updated.version})}));
    assert.equal((await fetch(path+publicMenu)).status,404);
  } finally {await worker.stop();}
});
