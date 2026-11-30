import assert from 'node:assert/strict';
import {crc32} from 'node:zlib';
import {performance} from 'node:perf_hooks';
import sharp from 'sharp';

const [url,approval]=process.argv.slice(2);
const origin=new URL(url);
if(approval!=='--remote-testing-approved'||origin.protocol!=='https:'||
  !/^livespace-r2-integration\.[a-z0-9-]+\.workers\.dev$/.test(origin.hostname)||
   origin.href!==origin.origin+'/') throw Error('Supply the isolated Worker URL and separate remote-test approval');
let token='';
for await(const chunk of process.stdin) {
  token+=chunk;
  if(token.length>1024) throw Error('Invalid test token');
}
token=token.trim();
if(token.length<32) throw Error('Supply the test secret on stdin');

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQVDIGAACuAGcVHqFfAAAAAElFTkSuQmCC','base64');
const corrupt=Buffer.from(png);
corrupt[41]=0;
corrupt.writeUInt32BE(crc32(corrupt.subarray(37,53)),53);
const dense=await sharp({create:{width:4800,height:4000,channels:3,background:'#756b52'}}).jpeg().toBuffer();
const pad=Buffer.alloc(60004);
pad.writeUInt16BE(0xffe2);
pad.writeUInt16BE(60002,2);
const near=Buffer.concat([dense.subarray(0,2),...Array(Math.floor((10_000_000-dense.length)/pad.length)).fill(pad),dense.subarray(2)]);

async function check(label,kind,bytes,mime,expected,fault) {
  const id=crypto.randomUUID();
  console.log(JSON.stringify({label,id,inputBytes:bytes.length}));
  const started=performance.now();
  const endpoint=new URL('/_test/r2-integration/step71-fe5a120d/'+id+'/'+kind,origin);
  if(fault) endpoint.searchParams.set('fault',fault);
  const response=await fetch(endpoint,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(90_000),
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({image:`data:${mime};base64,${bytes.toString('base64')}`})
  });
  const responseText=await response.text();
  let result;
  try {result=JSON.parse(responseText);}
  catch {
    const details=responseText.match(/1102|exceeded (?:CPU|memory)|out of memory/i)?.[0];
    console.log(JSON.stringify({label,id,status:response.status,nonJson:true,limits:details??null}));
    if(details) throw new Error('Runtime resource limit: '+details,{cause:'resource_limit'});
    throw Error(label+' returned a non-JSON response');
  }
  console.log(JSON.stringify({label,id,status:response.status,clientWallMs:Math.round(performance.now()-started),...result}));
  if(typeof expected==='number') {
    assert.equal(response.status,expected,label);
    assert.equal(result.variants,undefined,label);
    assert.deepEqual(result.operations,{puts:0,gets:0,heads:0,deletes:0},label);
    assert.equal(result.error.code,expected===422?'invalid_image':'media_optimization_unavailable');
    assert.equal(result.attempts,1,label);
    return result;
  }
  if(expected==='overlap'&&response.status===503&&result.error?.code==='media_upload_busy') {
    assert.equal(response.headers.get('retry-after'),'2');
    assert.equal(result.attempts,undefined);
    return result;
  }
  assert.equal(response.status,200,label);
  assert.equal(result.attempts,2,label);
  assert.equal(result.operations.puts,2,label);
  assert.equal(result.operations.gets,2,label);
  assert.deepEqual(result.variants.map(({mime,width,height})=>[mime,width,height]),
    [['image/webp',1000,833],['image/webp',400,333]],label);
  return result;
}

await check('corrupt compressed pixels','cover',corrupt,'image/png',422);
await check('injected provider outage','cover',png,'image/png',503,'service-unavailable');
const large=(label,expected)=>check(label,'menu',near,'image/jpeg',expected);
const concurrent=await Promise.allSettled([large('concurrent A','overlap'),large('concurrent B','overlap')]);
for(const result of concurrent) if(result.status==='rejected') throw result.reason;
assert.equal(concurrent.filter(result=>result.value.error?.code==='media_upload_busy').length,1);
await large('near-limit recovery','success');
