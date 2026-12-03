import { verifySensorControl } from './support/sensor-control.mjs';
import { verifyTenantPermissions } from './support/tenant-permissions.mjs';
// Local workerd + D1 + SQLite Durable Objects. No remote resources or credentials.
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { unstable_dev } from 'wrangler';
import WebSocket from 'ws';
import { runSimulator, simulatorOptions } from '../scripts/sensor-simulator.mjs';
import { startBrowser, delay } from './support/browser.mjs';
import { hashPassword } from '../cloudflare/core.mjs';
import { sanitizeLayout } from '../server/services/visualization.mjs';
import { verifyVisualizationWrites } from './support/visualization-write.mjs';
import { readFileSync } from 'node:fs';
// Floor-plan templates: a local KV stub only (no real namespace id); production has no TEMPLATES binding yet.
const TEMPLATES_STUB=[{binding:'TEMPLATES',id:'local-templates-stub'}];
const dir=await mkdtemp(join(tmpdir(),'livespace-cf-'));
const cli=(...args)=>execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js',...args,'--persist-to',dir],{stdio:'pipe',env:{...process.env,WRANGLER_SEND_METRICS:'false'}}).toString();
let worker,checks=0;
const check=(name,fn)=>Promise.resolve().then(fn).then(()=>{checks++;console.log('PASS',name);});
let cookie='',metricsCookie;
let origin;
async function api(path,method='GET',value,authenticated=true) {
 const res=await fetch(origin+'/api/v1'+path,{method,headers:{...(value?{'Content-Type':'application/json'}:{}),...(authenticated&&cookie?{cookie}:{}),Origin:origin},...(value?{body:JSON.stringify(value)}:{})});
 const data=await res.json();return {res,data};
}
function socket(t,headers={}){const ws=new WebSocket(origin.replace('http:','ws:')+'/ws/sensors',{headers:{Authorization:'Bearer '+t,...headers}});const queue=[],waiters=[];ws.on('message',x=>{const value=JSON.parse(x);if(waiters.length)waiters.shift()(value);else queue.push(value);});ws.on('unexpected-response',(_,res)=>console.error('WebSocket upgrade failed',res.statusCode));ws.on('error',e=>console.error('WebSocket error',e.message));return {ws,next:()=>queue.length?Promise.resolve(queue.shift()):Promise.race([new Promise(r=>waiters.push(r)),new Promise((_,r)=>setTimeout(()=>r(Error('WS timeout')),5000))])};}
try {
 cli('d1','migrations','apply','livespace','--local');console.log('PASS local additive D1 migrations');
 cli('d1','execute','livespace','--local','--file','cloudflare/seed.sql');
 const adminSql=join(dir,'admin.sql'),h=await hashPassword('test-password-123');
 await writeFile(adminSql,`INSERT INTO users(id,email,password_hash,name,role,created_at) VALUES('admin','admin@test.mn','${h}','Admin','admin','${new Date().toISOString()}');`,{mode:0o600});
 cli('d1','execute','livespace','--local','--file',adminSql);
 worker=await unstable_dev('cloudflare/worker.mjs',{config:'wrangler.jsonc',port:0,local:true,persistTo:dir,kv:TEMPLATES_STUB,vars:{LS_R2_MEDIA_ENABLED:'0',LS_PUBLIC_REGISTRATION_ENABLED:'1',LS_OWNER_SELF_REGISTRATION_ENABLED:'1'},logLevel:'error',experimental:{disableExperimentalWarning:true,watch:false,showInteractiveDevSession:false}});
 origin=`http://${worker.address}:${worker.port}`;
 await check('health, static allow-list and seeded catalog',async()=>{assert.equal((await api('/health')).data.ok,true);assert.equal((await api('/cafes')).data.cafes.length,12);assert.equal((await fetch(origin+'/server/lib/auth.mjs')).status,404);const page=await fetch(origin+'/');assert.equal(page.status,200);assert.match(page.headers.get('content-security-policy') || '',/default-src 'self'/);});
 await check('auth rejects anonymous admin and cross-origin writes',async()=>{assert.equal((await api('/admin/devices')).res.status,401);assert.equal((await fetch(origin+'/api/v1/auth/login',{method:'POST',headers:{Origin:'https://evil.invalid','Content-Type':'application/json'},body:'{}'})).status,403);});
 await check('unchanged scrypt password login and session',async()=>{const {res,data}=await api('/auth/login','POST',{email:'admin@test.mn',password:'test-password-123'});assert.equal(res.status,200,JSON.stringify(data));cookie=res.headers.get('set-cookie').split(';')[0];assert.equal((await api('/auth/me')).data.user.role,'admin');});
 await check('login privacy and session lifecycle match the Node behavior',async()=>{
  const account={email:'cf-session@example.invalid',password:'fixture-worker-session-password'};
  const issued=await api('/admin/users','POST',account);
  assert.equal(issued.res.status,201);
  const wrong=await api('/auth/login','POST',{...account,password:'synthetic-invalid-password'},false);
  const unknown=await api('/auth/login','POST',{...account,email:'cf-missing@example.invalid'},false);
  assert.equal(wrong.res.status,401);assert.equal(unknown.res.status,401);
  assert.deepEqual(wrong.data,unknown.data);
  assert.equal(wrong.res.headers.get('set-cookie'),null);
  const {res}=await api('/auth/login','POST',{...account,email:' CF-SESSION@example.invalid '},false);
  assert.equal(res.status,200);
  const setCookie=res.headers.get('set-cookie');
  assert.match(setCookie,/^ls_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000$/);
  const member=setCookie.split(';')[0];
  const memberRequest=(path,init={})=>fetch(origin+'/api/v1'+path,{...init,headers:{cookie:member,...init.headers}});
  assert.equal((await memberRequest('/auth/logout',{method:'POST',headers:{Origin:'https://example.invalid'}})).status,403);
  assert.equal((await memberRequest('/auth/me')).status,200);
  const logout=await memberRequest('/auth/logout',{method:'POST',headers:{Origin:origin}});
  assert.equal(logout.status,200);
  assert.match(logout.headers.get('set-cookie'),/; HttpOnly; SameSite=Lax; Max-Age=0$/);
  assert.equal((await memberRequest('/auth/me')).status,401);

  const latest=(await api('/auth/login','POST',account,false)).res.headers.get('set-cookie').split(';')[0];
  assert.notEqual(latest,member);
  assert.equal((await memberRequest('/auth/me',{headers:{cookie:latest}})).status,200);
  cli('d1','execute','livespace','--local','--command',"UPDATE sessions SET expires_at='2000-01-01T00:00:00.000Z' WHERE user_id=(SELECT id FROM users WHERE email='cf-session@example.invalid')");
  assert.equal((await memberRequest('/auth/me',{headers:{cookie:latest}})).status,401);
  const beforeDelete=(await api('/auth/login','POST',account,false)).res.headers.get('set-cookie').split(';')[0];
  cli('d1','execute','livespace','--local','--command',"DELETE FROM users WHERE email='cf-session@example.invalid'");
  assert.equal((await memberRequest('/auth/me',{headers:{cookie:beforeDelete}})).status,401);
 });
 await check('owner signup consumes the claim and inserts only the winning account',async()=>{
  const submitted=await api('/applications','POST',{cafe_name:'Claim race', contact_name:'Fixture',phone:'88000000',
   district:'Сүхбаатар',address:'Street',hours:'00:00–23:59'},false);
  assert.equal(submitted.res.status,201);
  const {claim_token}=submitted.data;
  assert.equal((await api('/applications/claim','POST',{claim_token},false)).res.status,401);
  const attempts=['cf-race-a@example.invalid','cf-race-b@example.invalid'];
  const results=await Promise.all(attempts.map(email=>api('/auth/register-owner','POST',{email,password:'claim-race-123',claim_token},false)));
  assert.equal(results.filter(result=>result.res.status===201).length,1);
  const winner=results.findIndex(result=>result.res.status===201);
  assert.equal((await api('/auth/login','POST',{email:attempts[1-winner],password:'claim-race-123'},false)).res.status,401);
 });
 await check('two-cafe role and nested-resource permissions match Node',()=>verifyTenantPermissions(origin,cookie));
 await check('Phase 11A menu D1 CRUD, tenant scope, atomic bulk and media fallback',async()=>{
  cli('d1','execute','livespace','--local','--command',"INSERT INTO cafes(id,name,owner_id,status,created_at,updated_at) VALUES('menu-cf','Menu fixture','admin','active','2026-01-01','2026-01-01')");
  const base='/owner/cafes/menu-cf/menu';
  assert.equal((await api(base+'/categories','GET',undefined,false)).res.status,401);
  // Administrators may maintain any café's menu (scope 'manage'); other owners still get 404 (tests/admin-cafes.test.mjs).
  assert.equal((await api('/owner/cafes/B/menu/categories')).res.status,200);
  assert.equal((await api('/owner/cafes/no-such-cafe/menu/categories')).res.status,404);
  let result=await api(base+'/categories','POST',{name:'Coffee',published:true});assert.equal(result.res.status,201,JSON.stringify(result.data));const category=result.data.item;
  result=await api(base+'/products','POST',{category_id:category.id,name:'Latte',base_price:4000,published:true});assert.equal(result.res.status,201,JSON.stringify(result.data));let product=result.data.item;
  assert.equal((await api('/cafes/menu-cf/menu')).data.products.length,1);
  result=await api(base+'/products/bulk','POST',{items:[{id:product.id,version:product.version,published:false}]});assert.equal(result.res.status,200,JSON.stringify(result.data));
  assert.equal((await api('/cafes/menu-cf/menu')).data.products.length,0);
  product=(await api(base+'/products/'+product.id)).data.item;
  const {readFileSync}=await import('node:fs');const image='data:image/jpeg;base64,'+readFileSync(new URL('./fixtures/upload-valid.jpg',import.meta.url)).toString('base64');
  result=await api(base+'/products/'+product.id+'/image','PUT',{version:product.version,image});assert.equal(result.res.status,200,JSON.stringify(result.data));product=result.data.item;
  assert.equal((await fetch(origin+'/api/v1/cafes/menu-cf/menu/products/'+product.id+'/image')).status,404);
  const privateImage=await fetch(origin+'/api/v1'+base+'/products/'+product.id+'/image',{headers:{cookie}});assert.equal(privateImage.status,200);assert.equal(privateImage.headers.get('content-type'),'image/jpeg');
  assert.equal((await api(base+'/products/'+product.id,'PATCH',{version:product.version,published:true})).res.status,200);
  assert.equal((await fetch(origin+'/api/v1/cafes/menu-cf/menu/products/'+product.id+'/image')).status,200);
 });
 await check('Phase 11B inventory D1 retry, authorization and public browser delta',async()=>{
  const menuBase='/owner/cafes/menu-cf/menu',stock='/owner/cafes/menu-cf/inventory';
  const product=(await api(menuBase+'/products')).data.items[0];
  const browser=new WebSocket(origin.replace('http:','ws:')+'/ws/browser/menu-cf?scope=public',{headers:{Origin:origin}});
  const frames=[];browser.on('message',x=>frames.push(JSON.parse(x)));await once(browser,'open');
  try{
   assert.equal((await api(stock,'GET',undefined,false)).res.status,401);
   assert.equal((await api('/owner/cafes/B/inventory')).res.status,404);
   const request={idempotency_key:'cf-stock',updates:[{product_id:product.id,version:0,mode:'quantity',quantity:3,low_stock_threshold:2,reason:'restock'}]};
   let result=await api(stock+'/mutations','POST',request);assert.equal(result.res.status,200,JSON.stringify(result.data));
   assert.equal((await api(stock+'/mutations','POST',request)).data.duplicate,true);
   const snapshot=await api('/cafes/menu-cf/inventory');assert.equal(snapshot.data.items[0].status,'available');assert.equal('quantity' in snapshot.data.items[0],false);
   for(let i=0;i<40&&!frames.some(x=>x.type==='inventory.changed');i++)await delay(25);
   const event=frames.find(x=>x.type==='inventory.changed');assert.ok(event);assert.equal(event.cafe_id,'menu-cf');assert.equal(event.items.length,1);assert.equal('quantity' in event.items[0],false);
   assert.ok(frames.find(x=>x.type==='live.snapshot').inventory.snapshot_url);
   result=await api(stock+'/mutations','POST',{idempotency_key:'cf-negative',updates:[{product_id:product.id,version:1,delta:-4,reason:'waste'}]});assert.equal(result.res.status,422);
   assert.equal((await api(stock+'/movements')).data.items.length,1);
  }finally{browser.close();await new Promise(resolve=>browser.once('close',resolve));}
 });
 await check('Phase 11C review aggregates, author/owner isolation, reply and moderation audit',async()=>{
  const adminCookie=cookie;
  const register=await api('/auth/register','POST',{email:'review-user@example.invalid',password:'local-review-password-123'},false);assert.equal(register.res.status,201);cookie=register.res.headers.get('set-cookie').split(';')[0];
  const created=await api('/cafes/menu-cf/reviews','POST',{taste:1,service:2,comfort:3,value:4,study:5,comment:'Local only'});assert.equal(created.res.status,201,JSON.stringify(created.data));let review=created.data.review;
  assert.equal((await api('/cafes/menu-cf/reviews','POST',{taste:5,service:5,comfort:5,value:5,study:5})).res.status,409);
  assert.equal((await api('/cafes/menu-cf/ratings')).data.overall_average,3);
  assert.equal((await api('/owner/cafes/menu-cf/reviews')).res.status,403);
  await api('/cafes/menu-cf/reviews/'+review.id+'/reports','POST',{reason:'Local report'});
  cookie=adminCookie;
  assert.equal((await api('/owner/cafes/menu-cf/reviews/'+review.id+'/reply','PUT',{version:0,text:'Local owner reply'})).res.status,200);
  assert.equal((await api('/cafes/menu-cf/reviews')).data.items[0].reply.text,'Local owner reply');
  assert.equal((await api('/cafes/menu-cf/reviews/'+review.id,'PATCH',{version:1,taste:5})).res.status,403);
  assert.equal((await api('/owner/cafes/menu-cf/reviews/'+review.id+'/reply','PUT',{version:1,text:'Owner response'})).res.status,200);
  assert.equal((await api('/admin/review-reports')).data.items.length,1);
  const result=await api('/admin/cafes/menu-cf/reviews/'+review.id+'/moderation','POST',{version:review.version,action:'hide',reason:'Local policy fixture'});assert.equal(result.res.status,200,JSON.stringify(result.data));review=result.data.review;
  assert.equal((await api('/cafes/menu-cf/ratings')).data.review_count,0);
  assert.equal((await api('/cafes/menu-cf/reviews')).data.items.length,0);
  assert.equal((await api('/admin/cafes/menu-cf/reviews/'+review.id+'/moderation')).data.items.length,1);
  assert.equal((await api('/admin/cafes/menu-cf/reviews/'+review.id+'/moderation','POST',{version:review.version,action:'restore',reason:'Local appeal fixture'})).res.status,200);
  assert.equal((await api('/cafes/menu-cf/ratings')).data.review_count,1);
  cookie=adminCookie;
 });
 await check('Phase 11D promotion rules, tenant scope and readiness',async()=>{
  assert.equal((await api('/ready')).res.status,200);
  const base='/owner/cafes/menu-cf/promotions',product=(await api('/owner/cafes/menu-cf/menu/products')).data.items[0];
  const input={title:'Local promotion fixture',type:'product_discount',discount_kind:'percentage',discount_value:25,starts_at:new Date(Date.now()-60000).toISOString(),ends_at:new Date(Date.now()+3600000).toISOString(),published:true,product_ids:[product.id]};
  const created=await api(base,'POST',input);assert.equal(created.res.status,201,JSON.stringify(created.data));
  assert.equal((await api('/cafes/menu-cf/promotions')).data.items.length,1);
  const preview=await api(base+'/preview','POST',{product_id:product.id});assert.equal(preview.res.status,200);assert.equal(preview.data.resulting_price,3000);
  assert.equal((await api('/owner/cafes/B/promotions')).res.status,404);
  assert.equal((await api(base,'POST',{...input,product_ids:['foreign']})).res.status,422);
  const paused=await api(base+'/'+created.data.promotion.id,'PATCH',{version:1,published:false});assert.equal(paused.res.status,200);
  assert.equal((await api('/cafes/menu-cf/promotions')).data.items.length,0);
 });
 await check('Super Admin ID binding, administrator restrictions, recent auth and session revocation',async()=>{
  const regularCookie=cookie;
  const rootSql=join(dir,'root.sql');
  await writeFile(rootSql,`INSERT INTO users(id,email,password_hash,name,role,created_at) VALUES('root-id','temuulenbayarjargal@icloud.com','${h}','Root','admin','${new Date().toISOString()}'); INSERT INTO super_admin_identity(singleton,user_id,bound_at) VALUES(1,'root-id','${new Date().toISOString()}');`,{mode:0o600});
  cli('d1','execute','livespace','--local','--file',rootSql);
  const account={email:'managed-admin@test.mn',password:'managed-test-password-123',role:'admin'};
  assert.equal((await api('/admin/users','POST',account)).res.status,403);
  assert.equal((await api('/auth/register','POST',{email:'forge@test.mn',password:'test-password-123',is_super_admin:true},false)).res.status,422);
  assert.equal((await api('/auth/register','POST',{email:'TEMUULENBAYARJARGAL@ICLOUD.COM',password:'test-password-123'},false)).res.status,403);
  const login=await api('/auth/login','POST',{email:'temuulenbayarjargal@icloud.com',password:'test-password-123'});
  assert.equal(login.data.user.is_super_admin,true);cookie=login.res.headers.get('set-cookie').split(';')[0];const rootCookie=cookie;metricsCookie=rootCookie;
  const created=await api('/admin/users','POST',account);assert.equal(created.res.status,201,JSON.stringify(created.data));const target=created.data.user.id;
  const targetLogin=await api('/auth/login','POST',{email:account.email,password:account.password});const targetCookie=targetLogin.res.headers.get('set-cookie').split(';')[0];
  cookie=regularCookie;
  for(const value of [{role:'user'},{disabled:true},{name:'Changed'}])assert.equal((await api('/admin/users/'+target,'PATCH',value)).res.status,403);
  assert.equal((await api('/admin/users/'+target+'/password','POST',{password:'changed-password-123'})).res.status,403);
  cookie=rootCookie;
  for(const value of [{role:'user'},{disabled:true}])assert.equal((await api('/admin/users/root-id','PATCH',value)).res.status,403);
  assert.equal((await api('/admin/users/root-id/password','POST',{password:'changed-password-123'})).res.status,403);
  cli('d1','execute','livespace','--local','--command',"UPDATE sessions SET authenticated_at='2000-01-01T00:00:00Z' WHERE user_id='root-id'");
  assert.equal((await api('/admin/users/'+target,'PATCH',{role:'owner'})).data.error.code,'recent_auth_required');
  assert.equal((await api('/auth/reauthenticate','POST',{password:'test-password-123'})).res.status,200);
  assert.equal((await api('/admin/users/'+target+'/password','POST',{password:'changed-password-123'})).res.status,200);
  cookie=targetCookie;assert.equal((await api('/auth/me')).res.status,401);
  cookie=rootCookie;
  assert.equal((await api('/admin/users/'+target,'PATCH',{role:'owner'})).res.status,200);
  assert.equal((await api('/admin/users/'+target,'PATCH',{disabled:true})).res.status,200);
  const events=(await api('/admin/audit')).data.events;
  assert.ok(events.some(e=>e.action==='super_admin.bind'));assert.ok(events.some(e=>e.action==='user.password_reset'));assert.ok(!JSON.stringify(events).includes('scrypt$'));
  cookie=regularCookie;
 });
 await check('remote sensor policy, leased execution, standby and legacy compatibility',async()=>{
  const regularCookie=cookie;
  assert.equal((await api('/admin/devices/CF-CONTROL/control')).res.status,403);
  assert.equal((await api('/admin/devices/CF-CONTROL/control','POST',{})).res.status,403);
  cookie=metricsCookie;
  try{await verifySensorControl({api,cli,origin,rootCookie:metricsCookie,socket});}
  finally{cookie=regularCookie;}
 });
 await check('registration, RBAC and favorites',async()=>{const x=await api('/auth/register','POST',{email:'user@test.mn',password:'test-password-123'});assert.equal(x.res.status,201);const adminCookie=cookie;cookie=x.res.headers.get('set-cookie').split(';')[0];assert.equal((await api('/admin/devices')).res.status,403);assert.deepEqual((await api('/me/favorites/A','PUT')).data.favorites,['A']);cookie=adminCookie;});
 await check('admin assigns and removes a cafe owner through the shared D1 policy',async()=>{
  const made=await api('/admin/users','POST',{email:'cf-owner@test.mn',password:'cf-owner-password-123',role:'owner'});assert.equal(made.res.status,201,JSON.stringify(made.data));
  assert.equal((await api('/admin/cafes/H/owner','PUT',{email:'user@test.mn'})).data.error.code,'owner_role_required');
  assert.equal((await api('/admin/cafes/H/owner','PUT',{email:'cf-owner@test.mn',extra:1})).res.status,422);
  const set=await api('/admin/cafes/H/owner','PUT',{email:'CF-OWNER@test.mn'});assert.equal(set.res.status,200,JSON.stringify(set.data));assert.equal(set.data.owner.email,'cf-owner@test.mn');
  assert.equal((await api('/admin/cafes/H')).data.cafe.owner.email,'cf-owner@test.mn');
  assert.deepEqual((await api('/admin/cafes/H/owner','PUT',{email:null})).data,{owner:null,changed:true});
  assert.equal((await api('/admin/cafes/H')).data.cafe.owner,null);
  const audit=(await api('/admin/audit')).res.status;assert.ok([200,403].includes(audit));
 });
 await check('several floor plans: the Worker saves and reads a v2 layout with the shared sanitizer',async()=>{
  const layout={version:2,plans:[{id:'upstairs',name:'Upstairs',floor:2,order:0,layout:{preset:'minimal',items:[{id:'s1',type:'stairs',x:110,y:200}]}},{id:'hall-a',name:'Hall A',floor:1,order:0,layout:{preset:'artistic',look:{name:'A',floor:'#EEE9E0'},overrides:{door:{side:'left',at:120}}}},{id:'hall-b',name:'Hall B',floor:1,order:1,layout:{preset:'minimal',items:[{id:'w1',type:'wall',x:400,y:260}]}}]};
  const saved=await api('/admin/cafes/H/visualization','PUT',{status:'ready',layout});assert.equal(saved.res.status,200,JSON.stringify(saved.data));
  const expected=sanitizeLayout(layout);assert.deepEqual(saved.data.visualization.layout,expected);assert.deepEqual(expected.plans.map(p=>p.id),['hall-a','hall-b','upstairs']);
  assert.deepEqual((await api('/admin/cafes/H')).data.cafe.visualization.layout,expected);
  const pub=(await api('/cafes/H',undefined,undefined,false)).data;assert.deepEqual((pub.cafe||pub).visualization.layout,expected);
  const broken=structuredClone(layout);broken.plans[1].id='upstairs';assert.equal((await api('/admin/cafes/H/visualization','PUT',{status:'ready',layout:broken})).res.status,400);
  const one={preset:'minimal',overrides:{plants:[[100,100,10]]}};assert.deepEqual((await api('/admin/cafes/H/visualization','PUT',{status:'ready',layout:one})).data.visualization.layout,one);
 });
 await check('Worker visualization writes preserve existing data and enforce layout and request limits',
  ()=>verifyVisualizationWrites(origin,cookie));
 await check('floor-plan templates on the Worker: KV routes, built-ins first, 400/403/409, duplicate and delete',async()=>{
  const list=await api('/templates',undefined,undefined,false);assert.equal(list.res.status,200);assert.deepEqual(list.data.templates.map(t=>[t.id,t.builtIn]),[['minimal',true],['artistic',true]]);assert.equal(list.data.source,'kv');
  const warm={id:'artistic-warm',name:'Артистик — дулаан',base:'artistic',look:{floorStyle:'wood',floor:'#F3E2C7',wall:'#7A3B2E'},starter:{preset:'artistic',overrides:{plants:[[100,100,10]]}}};
  assert.equal((await api('/admin/templates','POST',warm,false)).res.status,401);
  const made=await api('/admin/templates','POST',warm);assert.equal(made.res.status,201,JSON.stringify(made.data));assert.deepEqual(made.data.template.starter.overrides,{plants:[[100,100,10]]});
  assert.equal((await api('/admin/templates','POST',warm)).res.status,409);
  assert.equal((await api('/admin/templates','POST',{...warm,id:'Bad Id'})).res.status,400);
  assert.equal((await api('/admin/templates','POST',{...warm,id:'red',look:{floor:'red'}})).res.status,400);
  assert.equal((await api('/admin/templates/minimal','PUT',warm)).res.status,403);
  assert.equal((await api('/admin/templates/artistic','DELETE')).res.status,403);
  assert.equal((await api('/admin/templates/artistic-warm','PUT',{...warm,name:'Дулаан'})).data.template.name,'Дулаан');
  assert.equal((await api('/admin/templates/minimal/duplicate','POST',{})).data.template.id,'minimal-copy');
  assert.deepEqual((await api('/templates',undefined,undefined,false)).data.templates.map(t=>t.id),['minimal','artistic','artistic-warm','minimal-copy']);
  assert.deepEqual((await api('/admin/templates/minimal-copy','DELETE')).data,{ok:true,id:'minimal-copy'});
  const layout={preset:'artistic',overrides:{},look:made.data.template.look,templateId:'artistic-warm'};
  assert.equal((await api('/admin/cafes/H/visualization','PUT',{status:'ready',layout})).data.visualization.layout.templateId,'artistic-warm');
 });
 await check('wrangler.dev.jsonc (local development) matches wrangler.jsonc except environment-specific settings',()=>{
  const read=file=>JSON.parse(readFileSync(file,'utf8').split(/\r?\n/).filter(line=>!/^\s*\/\//.test(line)).join('\n'));
  const prod=read('wrangler.jsonc'),dev=read('wrangler.dev.jsonc');
  assert.equal(prod.kv_namespaces,undefined,'production has no TEMPLATES binding until its own namespace id exists');
  assert.equal(dev.name,'livespace-dev');assert.notEqual(dev.account_id,prod.account_id);
  assert.deepEqual(dev.kv_namespaces,[{binding:'TEMPLATES',id:'802c68b8a7d64f11a5d7257e8da3b5a7'}]);
  for(const key of ['name','account_id','kv_namespaces'])delete prod[key],delete dev[key];
  assert.equal(prod.vars.LS_R2_MEDIA_ENABLED,'1');
  assert.equal(dev.vars.LS_R2_MEDIA_ENABLED,'0');
  assert.equal(prod.vars.LS_MEDIA_MAINTENANCE,'0');
  assert.deepEqual({...dev,vars:{...dev.vars,LS_R2_MEDIA_ENABLED:'1'}},prod);
 });
 await check('admin registers a café on the Worker with only a name or with its owner; a wrong owner never undoes it',async()=>{
  assert.equal((await api('/admin/cafes','POST',{name:'X'},false)).res.status,401);
  const bare=await api('/admin/cafes','POST',{name:'  Шинэ кафе  '});assert.equal(bare.res.status,201,JSON.stringify(bare.data));
  assert.deepEqual([bare.data.cafe.name,bare.data.cafe.status,bare.data.owner,bare.data.owner_error],['Шинэ кафе','contacting',null,null]);
  assert.ok((await api('/admin/cafes')).data.cafes.some(c=>c.id===bare.data.cafe.id));
  const later=await api('/admin/cafes/'+bare.data.cafe.id+'/owner','PUT',{email:'cf-owner@test.mn'});assert.equal(later.data.owner.email,'cf-owner@test.mn');
  const full=await api('/admin/cafes','POST',{name:'Номт 2',category:'Коворкинг',hours:'08:00–22:00',total_seats:40,data_mode:'demo',status:'under_review',lat:47.918,lng:106.917,owner_email:'CF-OWNER@test.mn'});
  assert.equal(full.res.status,201,JSON.stringify(full.data));assert.equal(full.data.owner.email,'cf-owner@test.mn');
  const row=(await api('/admin/cafes/'+full.data.cafe.id)).data.cafe;assert.deepEqual([row.status,row.data_mode,row.total_seats,row.owner.email],['under_review','demo',40,'cf-owner@test.mn']);assert.ok(Number.isFinite(row.map_x));
  const wrong=await api('/admin/cafes','POST',{name:'Эзэмшигчгүй',owner_email:'user@test.mn'});assert.equal(wrong.res.status,201);assert.equal(wrong.data.owner,null);assert.ok(wrong.data.owner_error);
  assert.equal((await api('/admin/cafes','POST',{})).res.status,422);
  assert.equal((await api('/admin/cafes','POST',{name:'X',hours:'all day'})).res.status,422);
  assert.equal((await api('/admin/cafes','POST',{name:'X',status:'active'})).res.status,400);
 });
 await check('configure cafe and register simulated device',async()=>{assert.equal((await api('/admin/cafes/A','PATCH',{lat:47.918,lng:106.92,data_mode:'live',hours:'00:00–23:59'})).res.status,200);});
 const registered=await api('/admin/devices','POST',{id:'CF-SIM',cafe_id:'A',kind:'simulator',is_test:false});assert.equal(registered.res.status,201,JSON.stringify(registered.data));const t=registered.data.token;
 let s=socket(t);assert.equal((await s.next()).dataSource,'simulated');
 const frame={schemaVersion:1,type:'sensor.telemetry',messageId:'cf-message-1',deviceId:'CF-SIM',locationId:'A',timestamp:new Date().toISOString(),occupancy:{observedPeople:8,confidence:0.9},noise:{rms:0.01,dbfs:-40,estimatedDbSpl:null,calibrated:false},device:{batteryPercent:82,batteryTemperatureC:36.5,charging:true,inferenceMs:100,uptimeSeconds:10}};
 let ack;
 await check('durable ACK, private persistence and sanitized public projection',async()=>{s.ws.send(JSON.stringify(frame));ack=await s.next();assert.equal(ack.status,'accepted',JSON.stringify(ack));const records=(await api('/admin/measurements?device_id=CF-SIM')).data.measurements;assert.equal(records.length,1);assert.equal(records[0].observed_people,8);const c=(await api('/cafes/A')).data.cafe;assert.equal(c.live.sensor.observedPeople,8);assert.equal(c.live.sensor.dataSource,'simulated');assert.equal(c.occ,null);assert.equal(c.live.sensor.noise.estimatedDbSpl,null);assert.ok(!JSON.stringify(c).includes('batteryPercent'));});
 await check('public live cache is shared and contains no private sensor fields',async()=>{
  const first=await api('/live', 'GET', undefined, false),second=await api('/live', 'GET', undefined, true);
  assert.equal(first.res.status,200);assert.equal(first.data.server_time,second.data.server_time);
  assert.equal(first.res.headers.get('cache-control'),'no-store');
  assert.ok(!JSON.stringify(first.data).includes('token_hash'));assert.ok(!JSON.stringify(first.data).includes('batteryPercent'));
 });
 await check('duplicate is idempotent and altered replay rejected',async()=>{s.ws.send(JSON.stringify(frame));const x=await s.next();assert.equal(x.status,'duplicate');assert.equal(x.serverTimestamp,ack.serverTimestamp);s.ws.send(JSON.stringify({...frame,occupancy:{observedPeople:9}}));assert.equal((await s.next()).error.code,'message_id_conflict');assert.equal((await api('/admin/measurements?device_id=CF-SIM')).data.measurements.length,1);});
 await check('admin overview counts match device projections and enforce admin role',async()=>{
  assert.equal((await api('/admin/overview','GET',undefined,false)).res.status,401);
  const overview=(await api('/admin/overview')).data;
  const devices=(await api('/admin/devices')).data.devices.filter(device=>!device.revoked_at);
  const cafes=(await api('/admin/cafes')).data.cafes;
  assert.equal(overview.devices,devices.length);
  assert.equal(overview.devices_online,devices.filter(device=>device.online).length);
  assert.equal(overview.cafes,cafes.length);
  assert.equal(overview.active,cafes.filter(cafe=>cafe.status==='active').length);
  assert.ok(overview.measurements_24h>=1);
 });
 await check('history aggregation and private diagnostics',async()=>{const pub=await api('/cafes/A/sensor-history?source=simulated');assert.equal(pub.res.status,200,JSON.stringify(pub.data));assert.equal(pub.data.readings[0].observedPeople,8);assert.equal(pub.data.aggregates[0].eligibleForForecast,false);const priv=await api('/admin/cafes/A/sensor-history?source=simulated');assert.equal(priv.data.readings[0].batteryPercent,82);});
 await check('shared read admission preserves exact counts and warm history',async()=>{
  const metrics=async()=>{
   const response=await fetch(origin+'/api/v1/admin/resources',{headers:{Cookie:metricsCookie}});
   assert.equal(response.status,200);
   return (await response.json()).resources;
  };
  const probeStart=await metrics(),probeEnd=await metrics();
  const probe=probeEnd.queries-probeStart.queries,probeRows=probeEnd.rowsRead-probeStart.rowsRead;
  const sample=async run=>{
   const before=await metrics(),value=await run(),after=await metrics();
   return {value,queries:after.queries-before.queries-probe,rows:after.rowsRead-before.rowsRead-probeRows};
  };
  const cold=await sample(()=>api('/cafes/A/sensor-history?source=simulated&limit=1','GET',undefined,false));
  const warm=await sample(()=>api('/cafes/A/sensor-history?source=simulated&limit=01&unused=fixture','GET',undefined,false));
  assert.equal(cold.value.res.status,200);
  assert.deepEqual(warm.value.data,cold.value.data);
  assert.ok(cold.queries>warm.queries);
  let allowed,rejected;
  for(let i=0;i<5;i++){
   const result=await sample(()=>fetch(origin+'/api/v1/admin/overview',{headers:{Cookie:i%2?metricsCookie:cookie}}));
   if(result.value.status===429){rejected=result;break;}
   assert.equal(result.value.status,200);
   assert.ok((await result.value.json()).measurements_24h>=1);
   allowed=result;
  }
  assert.ok(allowed&&rejected);
  assert.ok(Number(rejected.value.headers.get('retry-after'))>0);
  assert.equal((await rejected.value.json()).error.code,'rate_limited');
  assert.ok(allowed.queries>rejected.queries);
  console.log('Local D1 admission sample',JSON.stringify({coldHistory:[cold.queries,cold.rows],warmHistory:[warm.queries,warm.rows],
   allowedOverview:[allowed.queries,allowed.rows],limitedOverview:[rejected.queries,rejected.rows]}));
  assert.equal((await fetch(origin+'/api/v1/health',{method:'POST'})).status,405);
  assert.equal((await fetch(origin+'/api/v1/health',{method:'HEAD'})).status,200);
  assert.equal((await fetch(origin+'/api/v1/cafes/fixture%ZZ')).status,400);
 });
 await check('reconnect replay survives connection replacement',async()=>{s.ws.close();await new Promise(r=>s.ws.once('close',r));await new Promise(r=>setTimeout(r,100));s=socket(t);await s.next();s.ws.send(JSON.stringify(frame));assert.equal((await s.next()).status,'duplicate');});
 await check('Cloudflare control ping/pong preserves telemetry timestamp and does not create readings',async()=>{
  const before=await api('/admin/devices');const lastSeen=before.data.devices.find(d=>d.id==='CF-SIM').last_seen_at;
  const count=(await api('/admin/measurements?device_id=CF-SIM')).data.measurements.length;
  const received=once(s.ws,'pong');s.ws.ping('android-30-second-heartbeat');assert.equal((await received)[0].toString(),'android-30-second-heartbeat');
  const after=await api('/admin/devices');assert.equal(after.data.devices.find(d=>d.id==='CF-SIM').last_seen_at,lastSeen);assert.equal((await api('/admin/measurements?device_id=CF-SIM')).data.measurements.length,count);
 });
 await check('strict validation and stale observation status',async()=>{
  s.ws.send(JSON.stringify({...frame,messageId:'invalid',extra:'not allowed'}));assert.equal((await s.next()).error.code,'validation_failed');
  s.ws.send(JSON.stringify({...frame,messageId:'stale',timestamp:new Date(Date.now()-45000).toISOString()}));assert.equal((await s.next()).status,'accepted');
  assert.equal((await api('/cafes/A')).data.cafe.live.sensor.status,'online'); // newest observation still wins
 });
 await check('worker restart retains replay receipts',async()=>{
  s.ws.close();await new Promise(r=>s.ws.once('close',r));await worker.stop();
  worker=await unstable_dev('cloudflare/worker.mjs',{config:'wrangler.jsonc',port:0,local:true,persistTo:dir,vars:{LS_R2_MEDIA_ENABLED:'0'},logLevel:'error',experimental:{disableExperimentalWarning:true,watch:false,showInteractiveDevSession:false}});
  origin=`http://${worker.address}:${worker.port}`;s=socket(t);await s.next();s.ws.send(JSON.stringify(frame));assert.equal((await s.next()).status,'duplicate');
 });
 await check('disable invalidates an established connection',async()=>{await api('/admin/devices/CF-SIM','PATCH',{enabled:false});s.ws.send(JSON.stringify({...frame,messageId:'disabled'}));assert.equal((await s.next()).error.code,'device_assignment_changed');});
 await check('stale and disconnected statuses use observation/connection state',async()=>{
  const d=await api('/admin/devices','POST',{id:'CF-STALE',cafe_id:'A',kind:'simulator'});const stale=socket(d.data.token);await stale.next();stale.ws.send(JSON.stringify({...frame,deviceId:'CF-STALE',messageId:'old-observation',timestamp:new Date(Date.now()-45000).toISOString()}));assert.equal((await stale.next()).status,'accepted');assert.equal((await api('/admin/devices')).data.devices.find(x=>x.id==='CF-STALE').status,'stale');stale.ws.close();await new Promise(r=>stale.ws.once('close',r));let offline=false;for(let i=0;i<20;i++){offline=(await api('/admin/devices')).data.devices.find(x=>x.id==='CF-STALE').status==='offline';if(offline)break;await delay(50);}assert.ok(offline);
 });
 await check('real registration rejects simulated source, rotation and revocation',async()=>{
  const d=await api('/admin/devices','POST',{id:'CF-REAL',cafe_id:'A',kind:'sensor'});assert.equal(d.res.status,201);
  let real=socket(d.data.token);assert.equal((await real.next()).dataSource,'real');
  real.ws.send(JSON.stringify({...frame,deviceId:'CF-REAL',messageId:'not-real',dataSource:'simulated'}));assert.equal((await real.next()).error.code,'simulation_not_allowed');
  await new Promise(r=>real.ws.once('close',r));await api('/admin/devices/CF-REAL/token','POST');
  assert.equal((await fetch(origin+'/ws/sensors',{headers:{Authorization:'Bearer '+d.data.token}})).status,401);
  await api('/admin/devices/CF-REAL','DELETE');assert.equal((await api('/admin/devices')).data.devices.find(x=>x.id==='CF-REAL').status,'disabled');
 });
 await check('Cloudflare sensor admission rejects wrong café and oversized frames',async()=>{
  const d=await api('/admin/devices','POST',{id:'CF-FRAME-LIMIT',cafe_id:'A',kind:'simulator'});
  assert.equal(d.res.status,201);
  const wrong=socket(d.data.token);
  try{
   await wrong.next();
   wrong.ws.send(JSON.stringify({...frame,deviceId:'CF-FRAME-LIMIT',locationId:'B',messageId:'wrong-cafe',timestamp:new Date().toISOString()}));
   assert.equal((await wrong.next()).error.code,'unauthorized_location');
  }finally{const closed=once(wrong.ws,'close');wrong.ws.close();await closed;}
  const large=socket(d.data.token);
  await large.next();
  const closed=once(large.ws,'close');
  large.ws.send('я'.repeat(8193));
  assert.equal((await closed)[0],1009);
  assert.equal((await api('/admin/measurements?device_id=CF-FRAME-LIMIT')).data.measurements.length,0);
 });
 await check('legacy HTTP ingestion preserves source separation',async()=>{
  const d=await api('/admin/devices','POST',{id:'CF-HTTP',cafe_id:'A',kind:'simulator'});
  const r=await fetch(origin+'/api/v1/ingest/measurements',{method:'POST',headers:{Authorization:'Bearer '+d.data.token,'Content-Type':'application/json'},body:JSON.stringify({schema_version:'1.0',cafe_id:'A',device_id:'CF-HTTP',timestamp:new Date().toISOString(),measurements:{noise_level_db:45}})});
  assert.equal(r.status,202,await r.text());assert.equal((await api('/admin/measurements?device_id=CF-HTTP')).data.measurements[0].data_source,'simulated');
 });
 await check('D1 failure never ACKs or partially stores a reading',async()=>{
  const d=await api('/admin/devices','POST',{id:'CF-FAIL',cafe_id:'A',kind:'simulator'});const failSocket=socket(d.data.token);await failSocket.next();
  cli('d1','execute','livespace','--local','--command',"CREATE TRIGGER reject_test_frame BEFORE INSERT ON measurements WHEN NEW.message_id='storage-fail' BEGIN SELECT RAISE(ABORT,'test failure'); END;");
  const envelope={...frame,deviceId:'CF-FAIL',messageId:'storage-fail',timestamp:new Date().toISOString()};
  failSocket.ws.send(JSON.stringify(envelope));assert.equal((await failSocket.next()).error.code,'storage_failed');assert.equal((await api('/admin/measurements?device_id=CF-FAIL')).data.measurements.length,0);
  cli('d1','execute','livespace','--local','--command','DROP TRIGGER reject_test_frame');
  const closed=once(failSocket.ws,'close');failSocket.ws.close();await closed;
  const retry=socket(d.data.token);
  try{
   assert.equal((await retry.next()).type,'sensor.ready');
   retry.ws.send(JSON.stringify(envelope));
   const accepted=await retry.next();assert.equal(accepted.status,'accepted');
   retry.ws.send(JSON.stringify(envelope));
   assert.deepEqual(await retry.next(),{...accepted,status:'duplicate'});
   assert.equal((await api('/admin/measurements?device_id=CF-FAIL')).data.measurements.length,1);
  }finally{retry.ws.close();}
 });
 await check('trial registration, GPS caching, owner edits and private application photos',async()=>{
  const pic='data:image/jpeg;base64,'+readFileSync(new URL('./fixtures/upload-valid.jpg',import.meta.url)).toString('base64');
  const fields={cafe_name:'CF Cafe',contact_name:'Owner',phone:'88000000',
   district:'Сүхбаатар',address:'Test address',hours:'00:00–23:59',photos:[pic]};
  const page=await fetch(origin+'/');
  assert.equal(page.headers.get('permissions-policy'),'camera=(), microphone=(), geolocation=(self)');
  const publicSignup=await api('/auth/register','POST',{email:'blocked@example.invalid',password:'trial-owner-123'},false);
  assert.equal(publicSignup.res.status,403);
  assert.equal(publicSignup.data.error.code,'registration_disabled');
  assert.equal((await api('/applications','POST',{...fields,lat:47.91},false)).res.status,422);
  const response=await api('/applications','POST',fields,false);
  assert.equal(response.res.status,201,JSON.stringify(response.data));
  const {cafe_id:cafe,claim_token}=response.data;
  const disabled=await api('/auth/register-owner','POST',{claim_token,email:'blocked@example.invalid',password:'trial-owner-123'},false);
  assert.equal(disabled.res.status,403);
  assert.equal(disabled.data.error.code,'registration_disabled');
  const manage='/admin/cafes/'+cafe,ownerRoute='/owner/cafes/'+cafe;
  assert.equal((await api(manage+'/status','POST',{status:'active'})).data.error.code,'missing_location');
  assert.equal((await api(manage,'PATCH',{lat:47.91,lng:106.921,map_x:0,map_y:0})).res.status,200);
  assert.equal((await api(manage+'/status','POST',{status:'active'})).res.status,200);
  const before=(await api('/cafes/'+cafe)).data.cafe;
  assert.deepEqual([before.lat,before.lng,before.x,before.y,before.live.mode],[47.91,106.921,520,454,'none']);
  await api('/cafes'); await api('/live');
  assert.equal((await api(manage,'PATCH',{lng:106.922})).res.status,200);
  assert.equal((await api(manage,'PATCH',{lat:null,lng:null})).res.status,422);
  assert.equal((await api('/cafes/'+cafe)).data.cafe.lng,106.922);
  assert.equal((await api('/cafes')).data.cafes.find(c=>c.id===cafe).lng,106.922);
  assert.equal((await api('/live')).data.updates.find(c=>c.id===cafe).lng,106.922);
  const credentials={email:'trial-owner@example.invalid',password:'trial-owner-123'};
  assert.equal((await api('/auth/reauthenticate','POST',{password:'test-password-123'})).res.status,200);
  assert.equal((await api('/admin/users','POST',{...credentials,role:'owner'})).res.status,201);
  const owner=await api('/auth/login','POST',credentials,false);assert.equal(owner.res.status,200);
  const savedCookie=cookie;cookie=owner.res.headers.get('set-cookie').split(';')[0];
  assert.equal((await api('/applications/claim','POST',{claim_token})).res.status,200);
  const edited=(await api(ownerRoute,'PATCH',{address:' Updated ',district:'Хан-Уул'})).data.cafe;
  assert.deepEqual([edited.address,edited.district,edited.category,edited.description,edited.email],['Updated','Хан-Уул','Кафе','','']);
  assert.equal((await api('/cafes/'+cafe)).data.cafe.lng,106.922);
  assert.equal((await api(ownerRoute+'/report?range=week')).data.status,'no_data');
  const yesterday=(await api(ownerRoute+'/report?range=yesterday')).data;
  assert.equal(yesterday.since.slice(11),'16:00:00.000Z');
  const stamp=new Date(Date.parse(yesterday.since)+3600000).toISOString();
  const badStamp=new Date(Date.parse(stamp)+3600000).toISOString();
  const lateReceipt=new Date(Date.parse(badStamp)+3600000).toISOString();
  cli('d1','execute','livespace','--local','--command',`
    INSERT INTO devices(id,cafe_id,token_hash,created_at) VALUES
      ('CF-REPORT-GOOD','${cafe}','fixture-report-good','${stamp}'),('CF-REPORT-LATE','${cafe}','fixture-report-late','${stamp}');
    INSERT INTO measurements(cafe_id,device_id,ts,received_at,raw,message_id,data_source,is_test,observed_people) VALUES
      ('${cafe}','CF-REPORT-GOOD','${stamp}','${stamp}','{}','report-good','real',0,6),
      ('${cafe}','CF-REPORT-LATE','${badStamp}','${lateReceipt}','{}','report-late','real',0,999);`);
  const report=(await api(ownerRoute+'/report?range=yesterday')).data;
  assert.equal(report.deviceId,'CF-REPORT-GOOD');
  assert.equal(report.busiestHour.averageObservedPeople,6);
  cli('d1','execute','livespace','--local','--command',`
    INSERT INTO cafes(id,name,status,owner_id,created_at,updated_at)
    SELECT 'CF-OWNER-SECOND','Second owned cafe','submitted',id,'2090-01-01','2090-01-01'
    FROM users WHERE email='trial-owner@example.invalid';
    INSERT INTO devices(id,cafe_id,token_hash,created_at,is_test)
    VALUES('CF-REPORT-SIM','${cafe}','fixture-report-sim','${stamp}',1);
    INSERT INTO measurements(cafe_id,device_id,ts,received_at,raw,message_id,data_source,is_test,observed_people)
    VALUES('${cafe}','CF-REPORT-SIM','${lateReceipt}','${lateReceipt}','{}','report-sim','simulated',1,777);`);
  assert.equal((await api('/owner/cafes','GET',undefined,false)).res.status,401);
  const catalogue=(await api('/owner/cafes')).data.cafes;
  assert.deepEqual(catalogue.map(item=>item.id),[cafe,'CF-OWNER-SECOND']);
  assert.deepEqual(catalogue[0].application.photos,edited.application.photos);
  assert.equal(catalogue[0].devices.length,3);
  assert.ok(catalogue[0].devices.every(d=>!('token_hash' in d)&&!('observation' in d)));
  assert.equal(catalogue[0].live.sensor.dataSource,'real');
  assert.equal(catalogue[0].live.sensor.deviceCount,2);
  assert.equal(catalogue[0].live.sensor.peopleStale,true);
  assert.equal(catalogue[1].application,null);
  assert.equal(catalogue[1].live.mode,'none');
  assert.equal((await api('/cafes/CF-OWNER-SECOND')).res.status,404);
  const refreshed=(await api(ownerRoute,'PATCH',{address:'Updated'})).data.cafe;
  assert.deepEqual(refreshed,{...catalogue[0],updated_at:refreshed.updated_at});
  const listed=(await api('/cafes')).data.cafes.find(item=>item.id===cafe);
  assert.deepEqual(listed,(await api('/cafes/'+cafe)).data.cafe);
  assert.ok(!('application' in listed)&&!('devices' in listed));
  assert.equal((await api('/admin/overview')).res.status,403);
  const historicQuery='?since='+encodeURIComponent(yesterday.since)+'&until='+encodeURIComponent(yesterday.until);
  const historic=(await api(ownerRoute+'/sensor-history'+historicQuery)).data;
  assert.equal(historic.deviceId,'CF-REPORT-LATE');
  assert.deepEqual((await api(ownerRoute+'/sensor-history'+historicQuery)).data,historic);
  assert.equal((await api(ownerRoute+'/sensor-history'+historicQuery,'GET',undefined,false)).res.status,401);
  assert.equal((await api('/owner/cafes/A/sensor-history'+historicQuery)).res.status,404);
  assert.equal((await api('/owner/cafes/A/report')).res.status,404);
  assert.equal((await api('/owner/cafes/A/sensor-history')).res.status,404);
  const url=edited.application.photos[0].url;
  const photo=await fetch(origin+url,{headers:{cookie}});
  assert.equal(photo.status,200);assert.match(photo.headers.get('cache-control'),/private/);
  assert.equal((await fetch(origin+url)).status,401);
  cookie=savedCookie;
  assert.deepEqual((await api('/templates')).data.templates.map(t=>t.id),['minimal','artistic']);
  assert.equal((await api('/admin/templates','POST',{id:'new',name:'New',base:'minimal'})).res.status,503);
 });
 await check('CLI simulator with replay and hibernating browser realtime',async()=>{
  const device=await api('/admin/devices','POST',{id:'CF-CLI',cafe_id:'A',kind:'simulator'});assert.equal(device.res.status,201);
  await runSimulator(simulatorOptions(['--url',origin.replace('http:','ws:')+'/ws/sensors','--device','CF-CLI','--location','A','--count','2','--interval','30','--people','12','--duplicate-every','1'],{LS_SENSOR_TOKEN:device.data.token}),{log:()=>{}});
  assert.equal((await api('/cafes/A')).data.cafe.live.sensor.observedPeople,12);
  if(process.env.BROWSER_PATH) {
   const browser=await startBrowser();
   try {
    await browser.send('Page.navigate',{url:origin+'/#cafe-A'});
    let ready=false;for(let i=0;i<200;i++){await delay(50);ready=await browser.evaluate(`document.documentElement?.classList.contains('ls-online') && document.querySelector('#publicSensor [data-observed-people]')?.textContent === '—' && !!document.querySelector('canvas')`);if(ready)break;}assert.ok(ready,'Cloudflare frontend did not show unknown offline occupancy');
    await browser.evaluate(`window.__cloudflareCanvas = document.querySelector('canvas'); true`);
    for(let i=0;i<100;i++){if(await browser.evaluate(`import('/js/services/platform.js').then(m=>m.platform.liveStatus==='live')`))break;await delay(50);}
    const config=await browser.evaluate(`import('/js/services/platform.js').then(m=>({status:m.platform.liveStatus,stream:m.platform.config.stream_enabled}))`);assert.deepEqual(config,{status:'live',stream:false},JSON.stringify({config:await browser.evaluate(`import('/js/services/platform.js').then(m=>m.platform.config)`),events:browser.events.filter(e=>e.method.startsWith('Network.webSocket')||e.method==='Runtime.exceptionThrown').slice(-12)}));
    const frame2={...frame,deviceId:'CF-CLI',messageId:'poll-update',timestamp:new Date().toISOString(),occupancy:{observedPeople:17}};
    const live=socket(device.data.token);await live.next();live.ws.send(JSON.stringify(frame2));assert.equal((await live.next()).status,'accepted');
    let updated=false;for(let i=0;i<260;i++){await delay(50);updated=await browser.evaluate(`document.querySelector('#publicSensor [data-observed-people]')?.textContent === '17'`);if(updated)break;}assert.ok(updated,'Polling failed to update browser');assert.equal(await browser.evaluate(`window.__cloudflareCanvas === document.querySelector('canvas')`),true);
    assert.equal(await browser.evaluate(`document.querySelector('[data-live-dbfs]').textContent`),'-40.0');live.ws.close();
    const realDevice=await api('/admin/devices','POST',{id:'CF-PUBLIC-REAL',cafe_id:'A',kind:'sensor'});
    const real=socket(realDevice.data.token);await real.next();
    try {
     for(const count of [0,5,2,0]) {
      real.ws.send(JSON.stringify({...frame,deviceId:'CF-PUBLIC-REAL',messageId:'real-poll-'+count+'-'+Date.now(),timestamp:new Date().toISOString(),occupancy:{observedPeople:count},noise:{dbfs:count===5?-25:-48,calibrated:false}}));
      assert.equal((await real.next()).status,'accepted');
      let synced=false;for(let i=0;i<260;i++){await delay(50);synced=await browser.evaluate(`document.querySelector('[data-plan-reliability]')?.textContent.includes('Ажиглагдсан хүмүүс: ${count}.') && document.querySelector('#publicSensor [data-observed-people]')?.textContent === '${count}'`);if(synced)break;}
      assert.ok(synced,'Real count did not reach Cloudflare polling visualization');
      assert.equal(await browser.evaluate(`document.querySelector('#addG').disabled && window.__cloudflareCanvas === document.querySelector('canvas')`),true);
      assert.equal(await browser.evaluate(`document.querySelector('[data-live-dbfs]').textContent`),count===5?'-25.0':'-48.0');
     }
    } finally {real.ws.close();}
   } finally {await browser.close();}
  }
 });
 await check('browser cafe rooms enforce Origin, scope, snapshots and session revocation',async()=>{
  const openRoom=(cafe,scope='public',authCookie=cookie,originHeader=origin)=>{
   const ws=new WebSocket(origin.replace('http:','ws:')+'/ws/browser/'+cafe+'?scope='+scope,{headers:{Origin:originHeader,...(authCookie?{Cookie:authCookie}:{})}});
   const queue=[],waiters=[];ws.on('message',x=>{if(x.toString()==='pong')return;const v=JSON.parse(x);if(waiters.length)waiters.shift()(v);else queue.push(v);});
   return {ws,next:(timeout=5000)=>queue.length?Promise.resolve(queue.shift()):Promise.race([new Promise(r=>waiters.push(r)),new Promise((_,r)=>setTimeout(()=>r(Error('Room timeout')),timeout))])};
  };
  // An independent room refresh can already be queued before the metadata edit.
  const editedSnapshot=async (client,initial,lng)=>{
   const deadline=Date.now()+5000;
   let version=initial.version;
   while(Date.now()<deadline){
    const snapshot=await client.next(deadline-Date.now());
    assert.equal(snapshot.type,'live.snapshot');
    assert.equal(snapshot.data.id,initial.data.id);
    assert.ok(!('diagnostics' in snapshot));
    assert.ok(snapshot.version>version,'Room snapshot versions must increase');
    if(snapshot.data.lng===lng)return snapshot;
    assert.equal(snapshot.data.lng,initial.data.lng);
    version=snapshot.version;
   }
   assert.fail('Room did not deliver the edited GPS within 5 seconds');
  };
  const rejected=openRoom('A','public','','https://evil.invalid');const status=await new Promise(resolve=>{rejected.ws.on('unexpected-response',(_,res)=>{resolve(res.statusCode);res.resume();rejected.ws.terminate();});rejected.ws.on('error',()=>{});});assert.equal(status,403);
  const rejectionStatus=client=>new Promise(resolve=>{client.ws.on('unexpected-response',(_,res)=>{resolve(res.statusCode);res.resume();client.ws.terminate();});client.ws.on('error',()=>{});});
  assert.equal(await rejectionStatus(openRoom('A','admin','')),401);
  const ownerLogin=await api('/auth/login','POST',{email:'trial-owner@example.invalid',password:'trial-owner-123'},false);
  assert.equal(ownerLogin.res.status,200);const ownerCookie=ownerLogin.res.headers.get('set-cookie').split(';')[0];
  assert.equal(await rejectionStatus(openRoom('A','owner',ownerCookie)),404);
  assert.equal(await rejectionStatus(openRoom('A','admin',ownerCookie)),403);
  assert.equal((await api('/admin/cafes/I','PATCH',{data_mode:'live',lat:47.918,lng:106.92})).res.status,200);
  const idleDevice=await api('/admin/devices','POST',{id:'CF-IDLE-ROOM',cafe_id:'I',kind:'simulator'});
  assert.equal(idleDevice.res.status,201);
  const idle=socket(idleDevice.data.token);await idle.next();
  const exclusive=new WebSocket(origin.replace('http:','ws:')+'/ws/sensors',{headers:{Authorization:'Bearer '+idleDevice.data.token}});
  assert.equal(await rejectionStatus({ws:exclusive}),409);
  const idleFrame={...frame,deviceId:'CF-IDLE-ROOM',locationId:'I',messageId:'idle-room',timestamp:new Date().toISOString(),occupancy:{observedPeople:31}};
  idle.ws.send(JSON.stringify(idleFrame));
  const accepted=await idle.next();assert.equal(accepted.status,'accepted');
  const other=openRoom('I','public','');
  try{
   const initial=await other.next();
   assert.equal(initial.data.id,'I');
   assert.equal(initial.data.live.sensor.observedPeople,31);
   assert.ok(!('diagnostics' in initial));
  }finally{other.ws.close();}
  idle.ws.close();
  const pub=openRoom('A','public',''),priv=openRoom('A','admin'),slow=openRoom('A','public','');
  try{const first=await pub.next(),privateFirst=await priv.next(),slowFirst=await slow.next();
   assert.equal(first.type,'live.snapshot');assert.equal(first.data.id,'A');assert.equal(first.data.lng,106.92);assert.ok(!('diagnostics'in first));
   assert.equal(slowFirst.type,'live.snapshot');assert.equal(slowFirst.data.id,'A');assert.equal(slowFirst.data.lng,first.data.lng);assert.ok(!('diagnostics'in slowFirst));
   assert.ok(Array.isArray(privateFirst.diagnostics));slow.ws.pause();
   const pong=new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>{pub.ws.off('message',onMessage);reject(new Error('Room pong timeout'));},5000);
    function onMessage(message){
     if(message.toString()!=='pong')return;
     clearTimeout(timeout);
     pub.ws.off('message',onMessage);
     resolve();
    }
    pub.ws.on('message',onMessage);
   });
   pub.ws.send('ping');await pong;
   const revoked=new Promise(resolve=>priv.ws.once('close',resolve));
   const revokedCookie=cookie;
   const hashed=(await import('../cloudflare/core.mjs')).sha(cookie.slice('ls_session='.length));
   cli('d1','execute','livespace','--local','--command',"DELETE FROM sessions WHERE token_hash='"+hashed+"'");
   const roomDevice=await api('/auth/login','POST',{email:'admin@test.mn',password:'test-password-123'});cookie=roomDevice.res.headers.get('set-cookie').split(';')[0];
   assert.equal((await api('/admin/cafes/A','PATCH',{description:'Room revalidation',lng:106.923})).res.status,200);
   assert.equal(await revoked,1008);
   assert.equal(await rejectionStatus(openRoom('A','admin',revokedCookie)),401);
   const updated=await editedSnapshot(pub,first,106.923);
   slow.ws.resume();assert.deepEqual(await editedSnapshot(slow,slowFirst,106.923),updated);
  }finally{slow.ws.resume();slow.ws.close();pub.ws.close();priv.ws.close();}
 });
 await check('quota exhaustion retains telemetry without an ACK or durable receipt',async()=>{
  const d=await api('/admin/devices','POST',{id:'CF-QUOTA',cafe_id:'A',kind:'simulator'});
  const client=socket(d.data.token);await client.next();
  cli('d1','execute','livespace','--local','--command',"CREATE TRIGGER quota_test BEFORE INSERT ON measurements WHEN NEW.message_id='quota-test' BEGIN SELECT RAISE(ABORT,'D1 error 7500 daily row read limit exceeded'); END;");
  client.ws.send(JSON.stringify({...frame,deviceId:'CF-QUOTA',messageId:'quota-test',timestamp:new Date().toISOString()}));
  const reply=await client.next();assert.equal(reply.type,'sensor.error');assert.equal(reply.error.code,'storage_failed');
  const records=(await api('/admin/measurements?device_id=CF-QUOTA')).data.measurements;assert.equal(records.length,0);
  const receipts=JSON.parse(cli('d1','execute','livespace','--local','--command',"SELECT COUNT(*) n FROM sensor_receipts WHERE device_id='CF-QUOTA'",'--json'));assert.equal(receipts[0].results[0].n,0);
  cli('d1','execute','livespace','--local','--command','DROP TRIGGER quota_test');client.ws.close();
 });
 console.log(`${checks} Cloudflare checks passed`);
} finally {if(worker)await worker.stop();await rm(dir,{recursive:true,force:true});}
