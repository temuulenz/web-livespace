import {readMediaUpload,withMediaUpload} from '../cloudflare/media-upload.mjs';
import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {createServer} from 'node:http';
import sharp from 'sharp';
import {DatabaseSync} from 'node:sqlite';
import {optimizeUpload,stripWebpMetadata} from '../cloudflare/media-optimization.mjs';
import {crc32} from 'node:zlib';
import {performance} from 'node:perf_hooks';
import {getPlatformProxy,unstable_dev} from 'wrangler';
import {decodeImage,inspectImage} from '../shared/image-validation.mjs';
import {d1Metrics} from '../cloudflare/resources.mjs';
import {run,first,error,sha,session} from '../cloudflare/core.mjs';
import {menuRoute} from '../cloudflare/menu.mjs';
import {partner} from '../cloudflare/partner.mjs';
import {historicalCafeMediaRoute} from '../cloudflare/historical-cafe-media.mjs';
import {cafeMediaRoute} from '../cloudflare/cafe-media.mjs';
import {mediaAdminRoute} from '../cloudflare/media-admin.mjs';
import {stageObject,discardStage,mediaKey} from '../cloudflare/r2-media.mjs';

const jpeg=await readFile(new URL('fixtures/upload-valid.jpg',import.meta.url));
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQVDIGAACuAGcVHqFfAAAAAElFTkSuQmCC','base64');
const image=(bytes=jpeg,mime='image/jpeg')=>'data:'+mime+';base64,'+bytes.toString('base64');
const photo={...inspectImage(jpeg),buffer:jpeg};
// Contract double backed by a strict local decoder. Workerd's separate test
// below exercises the actual Wrangler Images emulator.
const localImages={input(stream){return {transform({width,height,fit}){
  assert.equal(fit,'scale-down');
  return {async output({format,quality,anim}){
    assert.equal(format,'image/webp');
    assert.equal(anim,false);
    const input=Buffer.from(await new Response(stream).arrayBuffer());
    let output;
    try {output=await sharp(input,{failOn:'warning'}).rotate().resize({
      width,height,fit:'inside',withoutEnlargement:true
    }).webp({quality}).toBuffer();}
    catch {throw Object.assign(Error('IMAGES_TRANSFORM_ERROR 9516: Could not resize the image: error during decoding: Error while decoding the PNG image.'),{code:9516});}
    return {response:()=>new Response(output,{headers:{'Content-Type':format}})};
  }};
}};}};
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
      || await historicalCafeMediaRoute(req,override,user,ctx)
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
const withR2=override=>({...env,MEDIA_BUCKET:new Proxy(env.MEDIA_BUCKET,{get(target,key) {
  const value=Reflect.get(target,key);
  if(override[key]) return (...args)=>override[key](value.bind(target),...args);
  return typeof value==='function'?value.bind(target):value;
}})});
const failR2=methods=>withR2(Object.fromEntries(methods.map(method=>[
  method,async()=>{throw Error('binding failure');}
])));

before(async()=>{
  dir=await mkdtemp(join(tmpdir(),'livespace-r2-test-'));
  execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','d1','migrations','apply',
    'livespace','--local','--persist-to',dir],{stdio:'pipe',env:{...process.env,WRANGLER_SEND_METRICS:'false'}});
  const {d1_databases,r2_buckets,compatibility_date}=JSON.parse(await readFile('wrangler.jsonc','utf8'));
  const config=join(dir,'bindings.json');
  await writeFile(config,JSON.stringify({name:'livespace',d1_databases,r2_buckets,compatibility_date}));
  proxy=await getPlatformProxy({configPath:config,persist:{path:join(dir,'v3')},remoteBindings:false});
  env={...proxy.env,IMAGES:localImages,LS_R2_MEDIA_ENABLED:'1',LS_MEDIA_MAINTENANCE:'0'};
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

test('Phase 12 migrations also apply cleanly after the historical 0015/0016 schema',async()=>{
  const db=new DatabaseSync(':memory:');
  try {
    const files=(await (await import('node:fs/promises')).readdir('cloudflare/migrations')).sort();
    for(const file of files.filter(name=>name<'0015')) db.exec(await readFile('cloudflare/migrations/'+file,'utf8'));
    for(const file of ['0015_platform_settings.sql','0016_cafe_photos.sql'])
      db.exec(execFileSync('git',['show','91b5f3a:cloudflare/migrations/'+file],{encoding:'utf8'}));
    for(const file of files.filter(name=>name>='0017')) db.exec(await readFile('cloudflare/migrations/'+file,'utf8'));
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('cafe_photos','r2_media_objects','r2_media_transform_usage')").get().n,3);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  } finally {db.close();}
});

test('decoding validates input and the bounded WebP outputs preserve geometry',async()=>{
  const input=await sharp({create:{width:2400,height:1200,channels:3,background:'#347ae0'}}).png().toBuffer();
  const source={...inspectImage(input),buffer:input};
  const started=process.cpuUsage();
  const main=await optimizeUpload(env,source,'cover');
  const menuImage=await optimizeUpload(env,source,'menu');
  const cpu=process.cpuUsage(started);
  console.log(`Node/sharp contract double, 4 outputs: ${Math.round((cpu.user+cpu.system)/1000)} ms process CPU, ${process.resourceUsage().maxRSS} KiB whole-process peak RSS`);
  for(const [result,w,h] of [[main,1600,800],[menuImage,1000,500],[main.thumbnail,400,200]]) {
    assert.equal(result.mime,'image/webp');
    assert.deepEqual([result.width,result.height],[w,h]);
    const decoded=await sharp(result.buffer,{failOn:'warning'}).metadata();
    assert.equal(decoded.format,'webp');
    assert.equal(decoded.exif,undefined);
    assert.equal(decoded.xmp,undefined);
  }
  const huge=await sharp({create:{width:5000,height:4100,channels:3,background:'red'}}).png().toBuffer();
  assert.equal((await request(cover,'PUT',{image:image(huge,'image/png')},'owner')).status,422);
  const tooManyBytes=Buffer.alloc(10_000_001);
  assert.equal((await request(cover,'PUT',{image:image(tooManyBytes)},'owner')).status,413);
  const corrupt=Buffer.from(png);
  // Break the zlib stream and repair the CRC to exercise the decode gate.
  corrupt[41]=0;
  corrupt.writeUInt32BE(crc32(corrupt.subarray(37,53)),53);
  assert.equal(inspectImage(corrupt).mime,'image/png');
  assert.equal((await request(cover,'PUT',{image:image(corrupt,'image/png')},'owner')).status,422);
});

function webpChunk(tag,bytes) {
  const chunk=Buffer.alloc(8+bytes.length+(bytes.length%2));
  chunk.write(tag);
  chunk.writeUInt32LE(bytes.length,4);
  bytes.copy(chunk,8);
  return chunk;
}

test('only the confirmed Images decoder error is an invalid image',async()=>{
  const message='IMAGES_TRANSFORM_ERROR 9516: Could not resize the image: error during decoding: Error while decoding the PNG image.';
  for(const [error,status] of [
    [Object.assign(Error(message),{code:9516}),422],
    [Object.assign(Error('Internal failure'),{code:9516,status:503}),503],
    [Object.assign(Error('Bad upstream request'),{status:422}),503],
    [Object.assign(Error(message),{code:9999}),503]
  ]) {
    const images={input(){throw error;}};
    const response=await request(cover,'PUT',{image:image()},'owner',{...env,IMAGES:images});
    const result=await data(response,status);
    assert.equal(result.error.code,status===422?'invalid_image':'media_optimization_unavailable');
    assert.equal(JSON.stringify(result).includes(message),false);
    assert.equal(await usage(),0);
  }
});

test('upload backpressure rejects before reading and releases after failures',async()=>{
  const req=stream=>new Request('https://local.example/photo',{
    method:'PUT',headers:{'Content-Type':'application/json'},body:stream,duplex:'half'
  });
  const primary=req('{}');
  let release;
  const pending=withMediaUpload(primary,()=>new Promise((resolve,reject)=>{release=reject;}));
  let read=false,cancelled=false;
  const blocked=req(new ReadableStream({pull(){read=true;},cancel(){cancelled=true;}},{highWaterMark:0}));
  const response=await withMediaUpload(blocked,()=>assert.fail('Blocked upload entered'));
  assert.equal(response.status,503);
  assert.equal(response.headers.get('retry-after'),'2');
  assert.equal(read,false);
  assert.equal(cancelled,true);
  release(Error('provider failure'));
  await assert.rejects(pending,/provider failure/);
  const split=Buffer.from('{"name":"Өглөө"}');
  const recovered=req(new ReadableStream({start(controller){
    for(const byte of split) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  }}));
  assert.deepEqual(await withMediaUpload(recovered,()=>readMediaUpload(recovered,100)),{name:'Өглөө'});
  const large=req('{"a":"oversize"}');
  await assert.rejects(withMediaUpload(large,()=>readMediaUpload(large,4)),{status:413});
});

test('bounded upload parser decodes chunk-split fields into one arena and rejects bad input',async()=>{
  const split=async text=>{
    const bytes=Buffer.from(text);
    let position=0;
    const stream=new ReadableStream({pull(controller){
      if(position===bytes.length) controller.close();
      else controller.enqueue(bytes.subarray(position,position+=1));
    }});
    return readMediaUpload(new Request('https://local.example/photo',{
      method:'PUT',duplex:'half',headers:{'Content-Type':'application/json'},body:stream
    }),20000);
  };
  const text=JSON.stringify({name:'Монгол',nested:{image:'unchanged'},photos:[image(),image(png,'image/png')]});
  const read=await split(text.replace('"photos":','"ph\\u006ftos":').replace('image/jpeg','image\\/jpeg'));
  assert.equal(read.name,'Монгол');
  assert.equal(read.nested.image,'unchanged');
  assert.deepEqual(read.photos.map(x=>x.buffer),[jpeg,png]);
  assert.equal(read.photos[0].buffer.buffer,read.photos[1].buffer.buffer);
  await assert.rejects(split('{"image":"data:image/png;base64,AB=="}'),{status:422});
  await assert.rejects(split('{"image":"data:image/png;base64,AAA='),{status:400});
  await assert.rejects(split(`{"image":"${image()}","image":"${image()}"}`),{status:400});
});

test('WebP sanitizer removes EXIF and XMP chunks and their feature flags',async()=>{
  const webp=await sharp(png).webp().toBuffer();
  const header=Buffer.from(webp.subarray(0,12));
  const flags=Buffer.alloc(10);
  flags[0]=0x0c;
  const infected=Buffer.concat([header,webpChunk('VP8X',flags),webp.subarray(12),
    webpChunk('EXIF',Buffer.from('private EXIF')),webpChunk('XMP ',Buffer.from('private XMP'))]);
  infected.writeUInt32LE(infected.length-8,4);
  const cleaned=stripWebpMetadata(infected);
  assert.equal(cleaned[20]&0x0c,0);
  assert.equal(cleaned.includes(Buffer.from('private')),false);
  assert.deepEqual(await sharp(cleaned,{failOn:'warning'}).raw().toBuffer(),
    await sharp(webp,{failOn:'warning'}).raw().toBuffer());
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
  assert.equal(before.headers.get('content-type'),'image/webp');
  assert.equal(before.headers.get('cache-control'),'public, max-age=0, must-revalidate');
  assert.equal(inspectImage(Buffer.from(await before.arrayBuffer())).mime,'image/webp');
  const thumb=await request(publicCover+'?variant=thumbnail');
  assert.equal(thumb.status,200);
  assert.equal(thumb.headers.get('content-type'),'image/webp');
  const oldKey=(await first(env.DB,'SELECT object_key FROM cafe_images WHERE id=?',created.id)).object_key;
  const child=(await first(env.DB,'SELECT object_key FROM r2_media_objects WHERE parent_key=?',oldKey)).object_key;
  const unavailableImages={...env,IMAGES:{input(){throw Error('provider down');}}};
  assert.equal((await request(cover,'PUT',{image:image(png,'image/png'),version:created.version},'owner',unavailableImages)).status,503);
  assert.equal((await request(publicCover)).headers.get('etag'),before.headers.get('etag'));
  const charged=await usage();
  await run(env.DB,`CREATE TRIGGER fixture_image_update_failure BEFORE UPDATE ON cafe_images
    BEGIN SELECT RAISE(ABORT,'fixture metadata unavailable'); END`);
  try {
    assert.equal((await request(cover,'PUT',{image:image(png,'image/png'),version:created.version},'owner')).status,500);
  } finally {await run(env.DB,'DROP TRIGGER fixture_image_update_failure');}
  assert.equal(await usage(),charged);
  assert.equal((await request(publicCover)).headers.get('etag'),before.headers.get('etag'));
  const {image:updated}=await data(await request('/admin/cafes/a/images/cover','PUT',{
    image:image(png,'image/png'),version:created.version
  },'root'));
  assert.equal(updated.id,created.id);
  assert.notEqual(updated.version,created.version);
  assert.equal(await env.MEDIA_BUCKET.head(oldKey),null);
  assert.equal(await env.MEDIA_BUCKET.head(child),null);
  const newer=await request(publicCover,'GET',null,null,env,{'if-none-match':before.headers.get('etag')});
  assert.equal(newer.status,200);
  assert.equal(inspectImage(Buffer.from(await newer.arrayBuffer())).mime,'image/webp');
  const conditional=await request(publicCover,'GET',null,null,env,{'if-none-match':'W/'+newer.headers.get('etag')});
  assert.equal(conditional.status,304);
  const {image:g}=await data(await request(gallery,'POST',{image:image(),position:7},'owner'),201);
  assert.equal((await data(await request('/cafes/a/images/gallery'))).images[0].position,7);
  assert.equal((await request('/owner/cafes/b/images/gallery/'+g.id,'DELETE',{version:g.version},'other')).status,404);
  const privateGallery=g.url.slice('/api/v1'.length)+'?variant=thumbnail';
  const etag=(await request(privateGallery,'HEAD',null,'owner')).headers.get('etag');
  assert.ok(etag);
  assert.equal((await request(privateGallery,'GET',null,'other',env,{'if-none-match':etag})).status,404);
  const duringTransfer={...env,MEDIA_BUCKET:new Proxy(env.MEDIA_BUCKET,{get(target,key) {
    if(key==='get') return async objectKey=>{
      const object=await target.get(objectKey);
      await run(env.DB,"UPDATE cafes SET owner_id='other' WHERE id='a'");
      return object;
    };
    const value=Reflect.get(target,key);
    return typeof value==='function'?value.bind(target):value;
  }})};
  try {
    assert.equal((await request(privateGallery,'GET',null,'owner',duringTransfer)).status,404);
    assert.equal((await request(privateGallery,'HEAD',null,'owner',env,{'if-none-match':etag})).status,404);
    assert.equal((await request(privateGallery,'HEAD',null,'other',env,{'if-none-match':etag})).status,304);
  } finally { await run(env.DB,"UPDATE cafes SET owner_id='owner' WHERE id='a'"); }
  assert.equal((await request(privateGallery,'HEAD',null,'owner')).headers.get('etag'),etag);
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
    assert.equal(inspectImage(Buffer.from(await response.arrayBuffer())).mime,'image/webp');
    await Promise.all(waitUntil.splice(0));
    const outage=failR2(['get']);
    let stats;
    const originalMatch=globalThis.caches.default.match;
    globalThis.caches.default.match=async req=>{
      stats={queries:d1Metrics.queries,reads:d1Metrics.rowsRead,writes:d1Metrics.rowsWritten};
      return originalMatch(req);
    };
    const cached=await request(publicMenu,'GET',null,null,outage);
    assert.equal(cached.status,200);
    await cached.arrayBuffer();
    const overhead={queries:d1Metrics.queries-stats.queries,reads:d1Metrics.rowsRead-stats.reads,writes:d1Metrics.rowsWritten-stats.writes};
    assert.equal(overhead.queries,1);
    assert.equal(overhead.writes,0);
    console.log('Public menu cache-hit final check',JSON.stringify(overhead));

    globalThis.caches.default.match=async req=>{
      const response=await originalMatch(req);
      await run(env.DB,"UPDATE menu_categories SET published=0 WHERE id='cat'");
      return response;
    };
    try {assert.equal((await request(publicMenu,'GET',null,null,outage)).status,404);}
    finally {
      globalThis.caches.default.match=originalMatch;
      await run(env.DB,"UPDATE menu_categories SET published=1 WHERE id='cat'");
    }

    const duringReplacement=withR2({get:async(get,key)=>{
      const object=await get(key);
      await run(env.DB,"UPDATE menu_items SET image_ref=NULL WHERE id='product'");
      return object;
    }});
    const active=(await first(env.DB,"SELECT image_ref FROM menu_items WHERE id='product'")).image_ref;
    try {assert.equal((await request(menu,'GET',null,'owner',duringReplacement)).status,404);}
    finally {await run(env.DB,"UPDATE menu_items SET image_ref=? WHERE id='product'",active);}
    assert.equal((await request(menu,'GET',null,'owner',outage)).status,503);
    assert.equal((await request(menu,'GET',null,'other')).status,404);
    assert.equal((await request(menu,'GET',null,'root')).headers.get('cache-control'),'private, no-cache');
    assert.equal((await request(menu,'GET',null,'admin')).status,200);
    assert.equal((await request(menu.replace('/owner/','/admin/'),'GET',null,'admin')).status,403);
    await run(env.DB,"UPDATE menu_items SET published=0 WHERE id='product'");
    assert.equal((await request(publicMenu,'GET',null,null,outage)).status,404);
    await run(env.DB,"UPDATE menu_items SET published=1 WHERE id='product'");
    item=(await data(await request(menu,'PUT',{version:item.version,image:image(png,'image/png')},'admin'))).item;
    const newer=await request(publicMenu,'GET',null,null,env,{'if-none-match':etag});
    assert.equal(newer.status,200);
    assert.equal(newer.headers.get('content-type'),'image/webp');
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
  const charged=await usage();
  assert.ok(charged>0);
  assert.equal((await first(env.DB,'SELECT count(*) n FROM r2_media_objects')).n,4);
  const dry=await data(await request('/admin/media/reconcile','POST',{dry_run:true,scan:true},'root'));
  assert.deepEqual(dry.actions.map(x=>x.state).sort(),['retired','staged']);
  assert.equal(await usage(),charged);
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
  const legacyMenu=await request(publicMenu,'GET',null,null,legacy);
  assert.equal(legacyMenu.status,200);
  assert.equal(legacyMenu.headers.get('content-length'),String(jpeg.length));
  assert.deepEqual(Buffer.from(await legacyMenu.arrayBuffer()),jpeg);
  const mismatch=await request(publicMenu,'GET',null,null,legacy,{'if-none-match':'"other"'});
  assert.equal(mismatch.status,200);
  assert.deepEqual(Buffer.from(await mismatch.arrayBuffer()),jpeg);
  const matched=await request(publicMenu,'GET',null,null,legacy,{'if-none-match':legacyMenu.headers.get('etag')});
  assert.equal(matched.status,304);
  assert.equal((await matched.arrayBuffer()).byteLength,0);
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
  const noStorage=failR2(['get','head']);
  const conditional={'if-none-match':etag};
  assert.equal((await request(privateURL,'HEAD',null,'owner',noStorage,conditional)).status,304);
  assert.equal((await request(privateURL,'HEAD',null,'other',noStorage,conditional)).status,404);
  assert.equal((await request(privateURL,'HEAD',null,null,noStorage,conditional)).status,401);
  const duringTransfer=withR2({get:async(get,key)=>{
    const object=await get(key);
    await run(db,"UPDATE cafes SET owner_id='other' WHERE id=?",apply.cafe_id);
    return object;
  }});
  try {assert.equal((await request(privateURL,'GET',null,'owner',duringTransfer)).status,404);}
  finally {await run(db,"UPDATE cafes SET owner_id='owner' WHERE id=?",apply.cafe_id);}
  const replacement=await request(privateURL,'PUT',{image:image(png,'image/png')},'owner',env,{'if-match':etag});
  await data(replacement);
  assert.equal((await request(privateURL,'GET',null,'owner')).headers.get('content-type'),'image/webp');
  await data(await request(privateURL,'DELETE',null,'owner',env,{'if-match':replacement.headers.get('etag')}));
  assert.equal((await request(privateURL,'GET',null,'owner')).status,404);
  await data(await request('/admin/media/probe','POST',{},'root'));
  assert.equal((await env.MEDIA_BUCKET.list({prefix:'_test/r2-integration/'})).objects.length,0);
});

test('historical cover keeps its public URL, order and bytes on rerun and rollback',async()=>{
  await run(env.DB,`INSERT INTO cafe_photos(id,cafe_id,mime,size,width,height,sha256,position,is_cover,ready,bytes,created_at)
    VALUES('legacy-cover','b','image/jpeg',?,?,?,?,8,1,1,?,?)`,jpeg.length,photo.width,photo.height,sha(jpeg),jpeg,clock);
  const frozen={...env,LS_MEDIA_MAINTENANCE:'1',LS_R2_MEDIA_ENABLED:'0'};
  const endpoint='/cafes/b/photos/legacy-cover/file';
  const mode=async action=>data(await request('/admin/media/migration','POST',
     {mode:action,kind:'historical',id:'legacy-cover'},'root',frozen));
  const checkPhase=async phase=>{
    const list=await data(await request('/cafes/b/photos','GET',null,null,phase));
    assert.equal(list.photos[0].position,8);
    assert.equal(list.photos[0].is_cover,true);
    const response=await request(endpoint,'GET',null,null,phase);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('content-length'),String(jpeg.length));
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),jpeg);
    assert.equal((await request(endpoint,'GET',null,null,phase,{'if-none-match':response.headers.get('etag')})).status,304);
  };
  await checkPhase(frozen);
  assert.equal((await mode('dry-run')).status,'would_copy');
  assert.equal((await mode('copy')).status,'copied_verified');
  assert.equal((await mode('copy')).status,'verified');
  assert.equal((await mode('verify')).status,'verified');
  await checkPhase(env);
  const duringUnpublish=withR2({head:async(head,key)=>{
    const object=await head(key);
    await run(env.DB,"UPDATE cafe_photos SET ready=0 WHERE id='legacy-cover'");
    return object;
  }});
  try {assert.equal((await request(endpoint,'HEAD',null,null,duringUnpublish)).status,404);}
  finally {await run(env.DB,"UPDATE cafe_photos SET ready=1 WHERE id='legacy-cover'");}
  await checkPhase(frozen);
  assert.equal((await request(endpoint.replace('/cafes/','/owner/cafes/'),'GET',null,null,env)).status,401);
});

test('concurrent reservations cap monthly attempts including failed retries',async()=>{
  const month=new Date().toISOString().slice(0,7);
  const before=(await first(env.DB,'SELECT attempts FROM r2_media_transform_usage WHERE month=?',month)).attempts;
  await run(env.DB,'UPDATE r2_media_transform_usage SET attempts=3998 WHERE month=?',month);
  let calls=0;
  const binding={...env,IMAGES:{input(){calls++;throw Error('temporary error');}}};
  try {
    const results=await Promise.allSettled(Array.from({length:5},()=>optimizeUpload(binding,photo,'cover')));
    assert.equal(calls,2);
    assert.equal(results.filter(result=>result.reason?.code==='media_transform_limit').length,3);
    await assert.rejects(optimizeUpload(binding,photo,'cover'),{code:'media_transform_limit'});
    assert.equal((await first(env.DB,'SELECT attempts FROM r2_media_transform_usage WHERE month=?',month)).attempts,4000);
  } finally {await run(env.DB,'UPDATE r2_media_transform_usage SET attempts=? WHERE month=?',before,month);}
});

test('later application photos are capped, quota-accounted and private in R2', async () => {
  const application = await data(await request('/applications','POST',{
    cafe_name:'Later photos',contact_name:'Owner',phone:'88000000',
    district:'Сүхбаатар',address:'Street',hours:'00:00–23:59',photos:[]
  },'owner'),201);
  const path='/owner/cafes/'+application.cafe_id+'/application-photos';
  assert.equal((await request(path,'POST',{image:image()})).status,401);
  assert.equal((await request(path,'POST',{image:image()},'other')).status,404);
  assert.equal((await request(path,'POST',{image:'invalid'},'owner')).status,422);
  assert.equal((await request(path,'POST',{image:image()},'owner',{...env,LS_MEDIA_MAINTENANCE:'1'})).status,503);
  const previous=await usage(application.cafe_id);
  for(let i=0;i<4;i++){
    const saved=await data(await request(path,'POST',{image:image()},'owner'),201);
    assert.equal(saved.position,i);
    const url=saved.url.slice('/api/v1'.length);
    const response=await request(url,'GET',null,'owner');
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'private, no-cache');
    assert.equal((await request(url)).status,401);
    assert.equal((await request(url,'GET',null,'other')).status,404);
  }
  assert.ok(await usage(application.cafe_id)>previous);
  assert.equal((await request(path,'POST',{image:image()},'owner')).status,409);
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
    const wide=await sharp({create:{width:2400,height:1200,channels:3,background:'#5c6894'}}).jpeg().toBuffer();
    const large=Buffer.concat([wide.subarray(0,2),...Array(166).fill(segment),wide.subarray(2)]);
    assert.ok(large.length>9_900_000 && large.length<=10_000_000);
    const started=performance.now();
    const replacement=await fetch(path+menu,{method:'PUT',headers:{...credentials,'content-type':'application/json'},
      body:JSON.stringify({image:image(large),version:item.version})});
    const updated=(await data(replacement)).item;
    const media=await fetch(path+publicMenu);
    assert.equal(media.status,200);
    const bytes=Buffer.from(await media.arrayBuffer());
    assert.equal(Number(media.headers.get('content-length')),bytes.length);
    const main=inspectImage(bytes);
    assert.deepEqual([main.mime,main.width,main.height],['image/webp',1000,500]);
    const thumbnail=await fetch(path+publicMenu+'?variant=thumbnail');
    const thumb=inspectImage(Buffer.from(await thumbnail.arrayBuffer()));
    assert.deepEqual([thumb.mime,thumb.width,thumb.height],['image/webp',400,200]);
    console.log(`Wrangler offline: ${large.length} input bytes, ${bytes.length} primary bytes, ${Math.round(performance.now()-started)} ms upload/read wall time`);
    const revalidated=await fetch(path+publicMenu,{headers:{'if-none-match':media.headers.get('etag')}});
    assert.equal(revalidated.status,304);
    await data(await fetch(path+menu,{method:'DELETE',headers:{...credentials,'content-type':'application/json'},
      body:JSON.stringify({version:updated.version})}));
    assert.equal((await fetch(path+publicMenu)).status,404);
  } finally {await worker.stop();}
});
