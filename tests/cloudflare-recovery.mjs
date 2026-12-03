// Disposable D1/R2 recovery rehearsal. Run from the repository root.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getPlatformProxy, unstable_dev } from 'wrangler';
import WebSocket from 'ws';
import sharp from 'sharp';
import { batch, first, run, sha } from '../cloudflare/core.mjs';
import { activate, stageObject } from '../cloudflare/r2-media.mjs';
import { inspectImage } from '../shared/image-validation.mjs';

const temp=await mkdtemp(join(tmpdir(),'livespace-recovery-'));
const source=join(temp,'.wrangler','state');
const restored=join(temp,'restored');
const exportPath=join(temp,'d1.sql');
const configPath=join(temp,'fixture.json');
const storageConfig=join(temp,'storage.json');
const name='recovery-fixture-db';
const cafe='recovery-a', device='recovery-device', sensorToken='lsd_local_recovery_fixture';
const photoURL='/api/v1/files/photos/private-photo';
const galleryURL='/api/v1/cafes/recovery-a/photos/historical-photo/file';
const coverURL='/api/v1/cafes/recovery-a/images/cover';
const menuURL='/api/v1/cafes/recovery-a/menu/products/recovery-product/image';
const fixture=await readFile('tests/fixtures/upload-valid.jpg');
const image={...inspectImage(fixture),buffer:fixture};
const webp=await sharp(fixture).resize({width:120,withoutEnlargement:true}).webp().toBuffer();
const thumbnail={...inspectImage(webp),buffer:webp};
const fixtureTime=new Date().toISOString();
const variants=['owner','other','admin','expired'];
const cookie=actor=>'ls_session=local-recovery-'+actor;

const cli=(store,...args)=>execFileSync(process.execPath,[
  'node_modules/wrangler/bin/wrangler.js','d1',...args,'--local',...(args[0]==='export'?[]:['--persist-to',store]),'--config',configPath
],{env:{...process.env,WRANGLER_SEND_METRICS:'false'},stdio:['ignore','pipe','pipe']});
const proxy=path=>getPlatformProxy({configPath:storageConfig,persist:{path:join(path,'v3')},remoteBindings:false});
const worker=(path,vars)=>unstable_dev(resolve('cloudflare/worker.mjs'),{
  config:configPath,port:0,local:true,persistTo:path,logLevel:'error',vars,
  experimental:{disableExperimentalWarning:true,watch:false,showInteractiveDevSession:false}
});
const request=(app,path,actor,init={})=>app.fetch(path,{
  ...init,headers:{...init.headers,...(actor?{Cookie:cookie(actor)}:{})}
});

async function historicalMigration() {
  const db=new DatabaseSync(':memory:');
  try {
    const files=(await readdir('cloudflare/migrations')).sort();
    for(const file of files.filter(file=>file<'0015'))
      db.exec(await readFile(join('cloudflare/migrations',file),'utf8'));
    for(const file of ['0015_platform_settings.sql','0016_cafe_photos.sql'])
      db.exec(execFileSync('git',['show','91b5f3a:cloudflare/migrations/'+file],{encoding:'utf8'}));
    for(const file of files.filter(file=>file>='0017' && file<'0020'))
      db.exec(await readFile(join('cloudflare/migrations',file),'utf8'));
    db.prepare("INSERT INTO cafes(id,name,created_at,updated_at) VALUES(?,'Fixture',?,?)")
      .run(cafe,fixtureTime,fixtureTime);
    db.prepare(`INSERT INTO cafe_photos(id,cafe_id,mime,size,width,height,sha256,position,is_cover,ready,created_at)
       VALUES('historical-photo',?,?,?,?,?,?,8,1,1,?)`)
      .run(cafe,image.mime,fixture.length,image.width,image.height,sha(fixture),fixtureTime);
    const snapshot=()=>({
      photos:db.prepare('SELECT * FROM cafe_photos').all(),
      schema:db.prepare("SELECT name,sql FROM sqlite_schema WHERE name LIKE 'cafe_photo%' ORDER BY name").all()
    });
    const original=snapshot();
    const migration=await readFile('cloudflare/migrations/0020_historical_gallery_schema.sql','utf8');
    db.exec(migration);
    db.exec(migration);
    assert.deepEqual(snapshot(),original);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  } finally {db.close();}
}

const frame={type:'sensor.telemetry',schemaVersion:1,deviceId:device,locationId:cafe,messageId:'replayed-after-restore',
  timestamp:fixtureTime,occupancy:{observedPeople:4},noise:{dbfs:-42,calibrated:false},device:{}};
const payload=JSON.stringify(frame);

function connect(app,token=sensorToken) {
  return new WebSocket(`ws://${app.address}:${app.port}/ws/sensors`,{
    headers:{Authorization:'Bearer '+token},handshakeTimeout:5000
  });
}
async function next(ws,send) {
  const abort=AbortSignal.timeout(5000);
  const result=once(ws,'message',{signal:abort});
  if(send) ws.send(send);
  return JSON.parse((await result)[0].toString());
}

async function seed(storage) {
  const db=storage.DB;
  for(const actor of variants.filter(actor=>actor!=='expired')) {
    const role=actor==='admin'?'admin':'owner';
    await run(db,"INSERT INTO users(id,email,password_hash,role,created_at) VALUES(?,?,'fixture-unused',?,?)",
      actor,actor+'@example.invalid',role,fixtureTime);
  }
  for(const actor of variants) await run(db,`INSERT INTO sessions(token_hash,user_id,created_at,expires_at,authenticated_at)
    VALUES(?,?,?,?,?)`,sha(cookie(actor).slice('ls_session='.length)),actor==='expired'?'owner':actor,fixtureTime,
    actor==='expired'?'2000-01-01T00:00:00.000Z':'2099-01-01T00:00:00.000Z',fixtureTime);
  await run(db,"INSERT INTO cafes(id,name,owner_id,status,created_at,updated_at) VALUES(?,'Fixture','owner','active',?,?)",
    cafe,fixtureTime,fixtureTime);
  await run(db,"INSERT INTO applications(id,cafe_id,owner_id,form,created_at) VALUES('app',?,'owner','{}',?)",cafe,fixtureTime);
  await run(db,`INSERT INTO application_photos(id,application_id,file,mime,size,position,created_at)
    VALUES('private-photo','app','',?,?,0,?)`,image.mime,fixture.length,fixtureTime);
  await run(db,`INSERT INTO cafe_photos(id,cafe_id,mime,size,width,height,sha256,position,is_cover,ready,created_at)
    VALUES('historical-photo',?,?,?,?,?,?,8,1,1,?)`,cafe,image.mime,fixture.length,image.width,image.height,sha(fixture),fixtureTime);
  const [application,history,cover,menu]=await Promise.all([
    stageObject(storage,cafe,'gallery',image),
    stageObject(storage,cafe,'gallery',image),
    stageObject(storage,cafe,'cover',{...image,thumbnail}),
    stageObject(storage,cafe,'menu',image)
  ]);
  await batch(db,[
    ...activate(application.key),...activate(history.key),...activate(cover.key),...activate(menu.key),
    ['INSERT INTO media_objects(photo_id,cafe_id,object_key,sha256,created_at) VALUES(?,?,?,?,?)',
      'private-photo',cafe,application.key,application.hash,fixtureTime],
    ['INSERT INTO r2_media_historical(photo_id,destination_key) VALUES(?,?)','historical-photo',history.key],
    ["INSERT INTO cafe_images(id,cafe_id,kind,position,mime,object_key,updated_at) VALUES('current-cover',?,'cover',0,?,?,?)",
      cafe,image.mime,cover.key,fixtureTime],
    ["INSERT INTO menu_categories(id,cafe_id,name,published,created_at,updated_at) VALUES('recovery-cat',?,'Fixture',1,?,?)",cafe,fixtureTime,fixtureTime],
    [`INSERT INTO menu_images(id,cafe_id,mime,size,sha256,created_at,object_key,ready,r2_size)
      VALUES('recovery-menu-image',?,?,?,?,?,?,1,?)`,cafe,image.mime,fixture.length,menu.hash,fixtureTime,menu.key,fixture.length],
    [`INSERT INTO menu_items(id,cafe_id,category_id,name,base_price,published,image_ref,created_at,updated_at)
      VALUES('recovery-product',?,'recovery-cat','Fixture',5,1,'recovery-menu-image',?,?)`,cafe,fixtureTime,fixtureTime],
    ["INSERT INTO r2_media_transform_usage(month,attempts) VALUES(?,2)",fixtureTime.slice(0,7)],
    ["INSERT INTO devices(id,cafe_id,kind,is_test,token_hash,created_at) VALUES(?,?,'simulator',1,?,?)",
      device,cafe,sha(sensorToken),fixtureTime],
    ["INSERT INTO devices(id,cafe_id,kind,is_test,token_hash,created_at,revoked_at) VALUES(?,?,'simulator',1,?,?,?)",
      'revoked-device',cafe,sha('lsd_local_revoked_fixture'),fixtureTime,fixtureTime]
  ]);
}

function snapshot(db) {
  const ordered={
    d1_migrations:'id', users:'id', sessions:'token_hash', cafes:'id', devices:'id',
    measurements:'id', sensor_receipts:'device_id,message_id', application_photos:'id',
    cafe_photos:'id', cafe_images:'id', menu_images:'id', menu_items:'id', media_objects:'photo_id', r2_media_objects:'object_key',
    r2_media_historical:'photo_id', r2_media_usage:'scope', r2_media_transform_usage:'month'
  };
  return Object.fromEntries(Object.entries(ordered).map(([table,key])=>[table,db.prepare(`SELECT * FROM ${table} ORDER BY ${key}`).all()]));
}
async function readSqlite(path) {
  const files=await readdir(join(path,'v3','d1'),{recursive:true});
  const file=files.find(name=>name.endsWith('.sqlite')&&!name.endsWith('metadata.sqlite'));
  assert.ok(file,'Local D1 SQLite file missing');
  const db=new DatabaseSync(join(path,'v3','d1',file),{readOnly:true});
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    assert.equal(db.prepare('SELECT count(*) n FROM photo_bytes').get().n,0);
    for(const table of ['menu_images','cafe_photos'])
      assert.equal(db.prepare(`SELECT count(*) n FROM ${table} WHERE bytes IS NOT NULL`).get().n,0);
    return snapshot(db);
  } finally {db.close();}
}

let app,sourceProxy,targetProxy;
try {
  const config=JSON.parse(await readFile('wrangler.jsonc','utf8'));
  const {account_id,assets,build,r2_buckets,...local}=config;
  const bindings={
    name:'livespace-disposable-recovery', workers_dev:false, compatibility_date:local.compatibility_date,
    r2_buckets:[{binding:'MEDIA_BUCKET',bucket_name:'recovery-fixture-bucket'}],
    d1_databases:[{binding:'DB',database_name:name,database_id:'00000000-0000-4000-8000-000000000158',
      migrations_dir:resolve('cloudflare/migrations')}]
  };
  await writeFile(configPath,JSON.stringify({...local,...bindings,main:resolve('cloudflare/worker.mjs')}),{mode:0o600});
  await writeFile(storageConfig,JSON.stringify(bindings),{mode:0o600});
  await historicalMigration();
  cli(source,'migrations','apply',name);
  sourceProxy=await proxy(source);
  await seed(sourceProxy.env);
  await sourceProxy.dispose();
  sourceProxy=null;

  app=await worker(source);
  const firstSocket=connect(app);
  assert.equal((await next(firstSocket)).type,'sensor.ready');
  // Simulate a client that loses its ACK. Observe the committed receipt separately.
  firstSocket.send(payload);
  let receipt;
  for(let attempt=0;attempt<30 && !receipt;attempt++) {
    const response=await request(app,'/api/v1/admin/measurements?device_id='+device,'admin');
    assert.equal(response.status,200);
    const {measurements}=await response.json();
    receipt=measurements.find(row=>row.message_id===frame.messageId);
    if(!receipt) await new Promise(r=>setTimeout(r,25));
  }
  assert.ok(receipt,'Telemetry never reached durable readback');
  const originalClose=once(firstSocket,'close');
  firstSocket.close();
  await originalClose;
  await app.stop();
  app=null;

  cli(source,'export',name,'--output',exportPath);
  cli(restored,'execute',name,'--file',exportPath);
  const original=await readSqlite(source), imported=await readSqlite(restored);
  assert.deepEqual(imported,original);
  assert.equal(imported.measurements.length,1);
  assert.equal(imported.sensor_receipts.length,1);
  assert.match(imported.d1_migrations.at(-1).name,/^0020_/);
  const reserved=imported.r2_media_objects.reduce((sum,row)=>sum+row.size,0);
  assert.equal(reserved,4*fixture.length+webp.length);
  assert.equal(imported.r2_media_usage.find(s=>s.scope==='').bytes,reserved);
  assert.equal(imported.r2_media_usage.find(s=>s.scope===cafe).bytes,reserved);
  const acceptedAt=imported.sensor_receipts[0].accepted_at;
  console.log('D1 export/import, source and target SQLite integrity, ledger, fixture rows and absent legacy payloads passed');

  // The target has D1 pointers but did not inherit R2 or Durable Object storage.
  assert.ok((await readdir(source,{recursive:true})).some(path=>path.startsWith('v3/do/')));
  assert.ok(!(await readdir(restored,{recursive:true})).some(path=>path.startsWith('v3/do/')));
  app=await worker(restored);
  assert.equal((await request(app,galleryURL)).status,503);
  assert.equal((await request(app,photoURL,'owner')).status,503);
  assert.equal((await request(app,photoURL)).status,401);
  await app.stop();
  app=null;

  sourceProxy=await proxy(source);
  targetProxy=await proxy(restored);
  const beforeCopy=await targetProxy.env.MEDIA_BUCKET.list();
  assert.equal(beforeCopy.objects.length,0);
  for(const row of imported.r2_media_objects) {
    const object=await sourceProxy.env.MEDIA_BUCKET.get(row.object_key);
    const bytes=await object.arrayBuffer();
    assert.equal(bytes.byteLength,row.size);
    assert.equal(sha(new Uint8Array(bytes)),row.sha256);
    await targetProxy.env.MEDIA_BUCKET.put(row.object_key,bytes,{
      sha256:row.sha256,httpMetadata:object.httpMetadata,customMetadata:object.customMetadata
    });
    const checked=await targetProxy.env.MEDIA_BUCKET.get(row.object_key);
    assert.equal(checked.httpMetadata.contentType,row.parent_key?thumbnail.mime:image.mime);
    assert.equal(checked.customMetadata.sha256,row.sha256);
    assert.equal(sha(new Uint8Array(await checked.arrayBuffer())),row.sha256);
  }
  await sourceProxy.dispose();
  sourceProxy=null;
  await targetProxy.dispose();
  targetProxy=null;

  app=await worker(restored);
  for(const [path,actor,bytes=fixture] of [[galleryURL],[menuURL],[coverURL],[coverURL+'?variant=thumbnail',null,webp],
    [photoURL,'owner'],[photoURL,'admin']]) {
    const response=await request(app,path,actor);
    assert.equal(response.status,200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
    const etag=response.headers.get('etag');
    assert.equal((await request(app,path,actor,{headers:{'If-None-Match':etag}})).status,304);
  }
  assert.equal((await request(app,photoURL,'other')).status,404);
  assert.equal((await request(app,photoURL,'expired')).status,401);
  assert.equal((await request(app,'/api/v1/admin/measurements','owner')).status,403);
  const registration=await request(app,'/api/v1/auth/register',null,{method:'POST',
    headers:{'Content-Type':'application/json'},body:'{}'});
  assert.equal(registration.status,403);
  assert.equal((await registration.json()).error.code,'registration_disabled');
  const ownerRegistration=await request(app,'/api/v1/auth/register-owner',null,{method:'POST',
    headers:{'Content-Type':'application/json'},body:'{}'});
  assert.equal(ownerRegistration.status,403);
  assert.equal((await ownerRegistration.json()).error.code,'registration_disabled');
  const revoked=connect(app,'lsd_local_revoked_fixture');
  const [,denial]=await once(revoked,'unexpected-response',{signal:AbortSignal.timeout(5000)});
  assert.equal(denial.statusCode,401);
  denial.resume();

  const replaySocket=connect(app);
  assert.equal((await next(replaySocket)).type,'sensor.ready');
  const duplicate=await next(replaySocket,payload);
  assert.deepEqual(duplicate,{type:'sensor.ack',messageId:frame.messageId,status:'duplicate',serverTimestamp:acceptedAt});
  const replayClose=once(replaySocket,'close');
  replaySocket.close();
  await replayClose;
  await app.stop();
  app=null;
  const afterReplay=await readSqlite(restored);
  assert.deepEqual(afterReplay.measurements,imported.measurements);
  assert.deepEqual(afterReplay.sensor_receipts,imported.sensor_receipts);
  assert.deepEqual(afterReplay.r2_media_usage,imported.r2_media_usage);
  console.log('Restored R2 bytes, conditional and private access, disabled registration, revoked device and lost ACK replay passed');

  app=await worker(restored,{LS_MEDIA_MAINTENANCE:'1'});
  const frozenRead=await request(app,photoURL,'owner');
  assert.equal(frozenRead.status,200);
  assert.deepEqual(Buffer.from(await frozenRead.arrayBuffer()),fixture);
  const frozenWrite=await request(app,photoURL,'owner',{method:'DELETE'});
  assert.equal(frozenWrite.status,503);
  assert.equal((await frozenWrite.json()).error.code,'media_maintenance');
  const restarted=connect(app);
  assert.equal((await next(restarted)).type,'sensor.ready');
  assert.deepEqual(await next(restarted,payload),duplicate);
  const restartClose=once(restarted,'close');
  restarted.close();
  await restartClose;
  await app.stop();
  app=null;
  const frozen=await readSqlite(restored);
  assert.deepEqual(frozen.measurements,imported.measurements);
  assert.deepEqual(frozen.sensor_receipts,imported.sensor_receipts);
  assert.deepEqual(frozen.media_objects,imported.media_objects);
  console.log('R2-aware media freeze preserved reads, blocked writes and replay survived another Worker restart');
} finally {
  await app?.stop();
  await sourceProxy?.dispose();
  await targetProxy?.dispose();
  await rm(temp,{recursive:true,force:true});
}
