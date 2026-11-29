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

const wide=await sharp({create:{width:2400,height:1200,channels:3,background:'#56789a'}})
  .withExif({IFD0:{Artist:'Synthetic test metadata'}}).jpeg().toBuffer();
const xml=Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/"/>');
const app1=Buffer.alloc(4);
app1.writeUInt16BE(0xffe1);
app1.writeUInt16BE(xml.length+2,2);
const metadata=Buffer.concat([wide.subarray(0,2),app1,xml,wide.subarray(2)]);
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
  const endpoint=new URL('/_test/r2-integration/'+id+'/'+kind,origin);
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
    if(fault) assert.equal(result.error.code,'test_injected_failure');
    return;
  }
  assert.equal(response.status,200,label);
  assert.equal(result.attempts,2,label);
  assert.deepEqual(result.variants.map(({mime,width,height})=>[mime,width,height]),
    expected.map(([width,height])=>['image/webp',width,height]),label);
}

const failures=[];
async function verify(...args) {
  try {await check(...args);}
  catch(cause) {
    if(cause.cause==='resource_limit') throw cause;
    failures.push(args[0]);
    console.error(cause.message);
  }
}
await verify('cover with EXIF and XMP','cover',metadata,'image/jpeg',[[1600,800],[400,200]]);
await verify('menu resize','menu',wide,'image/jpeg',[[1000,500],[400,200]]);
await verify('injected partial write','cover',wide,'image/jpeg',409,'after-first-put');
await verify('no upscale after injected failure','cover',png,'image/png',[[1,1],[1,1]]);
await verify('malformed','cover',Buffer.from('invalid'),'image/jpeg',422);
await verify('truncated','cover',wide.subarray(0,-2),'image/jpeg',422);
await verify('corrupt compressed pixels','cover',corrupt,'image/png',422);
await verify('oversize','cover',Buffer.alloc(10_000_001),'image/jpeg',413);
const large=label=>verify(label,'menu',near,'image/jpeg',[[1000,833],[400,333]]);
await large('near limit');
const concurrent=await Promise.allSettled([large('concurrent A'),large('concurrent B')]);
for(const result of concurrent) if(result.status==='rejected') throw result.reason;
assert.deepEqual(failures,[]);
