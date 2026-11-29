import {readMediaUpload,withMediaUpload} from '../../cloudflare/media-upload.mjs';
import {DurableObject} from 'cloudflare:workers';
import {timingSafeEqual} from 'node:crypto';
import {error,fail,json,sha} from '../../cloudflare/core.mjs';
import {decodeUpload,IMAGE_JSON_LIMIT,MAX_UPLOAD} from '../../cloudflare/r2-media.mjs';
import {optimizeUpload} from '../../cloudflare/media-optimization.mjs';

const path=/^\/_test\/r2-integration\/step71-fe5a120d\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/(cover|menu)$/;
const authorized=(request,env)=>{
  const token=env.TEST_TOKEN;
  const supplied=request.headers.get('Authorization');
  return typeof token==='string' && token.length>=32 && supplied &&
    timingSafeEqual(Buffer.from(sha(supplied)),Buffer.from(sha('Bearer '+token)));
};

function assertMetadataFreeWebp(bytes) {
  const webp=Buffer.from(bytes);
  if(webp.toString('ascii',0,4)!=='RIFF'||webp.toString('ascii',8,12)!=='WEBP') throw Error('Invalid WebP');
  for(let offset=12;offset<webp.length;) {
    const type=webp.toString('ascii',offset,offset+4),size=webp.readUInt32LE(offset+4);
    if(type==='EXIF'||type==='XMP '||(type==='VP8X'&&(webp[offset+8]&0x0c))) throw Error('Metadata retained');
    offset+=8+size+(size%2);
  }
}

export default {
  fetch(request,env) {
    if(request.method!=='POST'||!path.test(new URL(request.url).pathname)||!authorized(request,env))
      return new Response(null,{status:404});
    return env.TEST_BACKEND.getByName('isolated-media-test').fetch(request);
  }
};

export class MediaTestBackend extends DurableObject {
  fetch(request) {return withMediaUpload(request,()=>this.test(request));}

  async test(request) {
    const [,id,kind]=path.exec(new URL(request.url).pathname);
    const {storage}=this.ctx;
    const admission=storage.transactionSync(()=>{
      storage.sql.exec('CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY)');
      const count=storage.sql.exec('SELECT count(*) AS n FROM runs').one().n;
      if(count>=6) return 429;
      if(storage.sql.exec('SELECT id FROM runs WHERE id=?',id).toArray().length) return 409;
      storage.sql.exec('INSERT INTO runs VALUES(?)',id);
      return 200;
    });
    if(admission!==200) return json({error:{code:'test_admission'}},admission);
    let attempts=0;
    const started=performance.now();
    const keys=[];
    const operations={puts:0,gets:0,heads:0,deletes:0};
    const bucket=this.env.MEDIA_BUCKET;
    const fault=new URL(request.url).searchParams.get('fault');
    const IMAGES=fault==='service-unavailable'
      ? {input(){throw Object.assign(Error('Injected provider failure'),{code:9516,status:503});}}
      : this.env.IMAGES;
    try {
      const input=await readMediaUpload(request,IMAGE_JSON_LIMIT);
      const image=decodeUpload(input.image,MAX_UPLOAD);
      // The harness has no D1 binding. Exercise the production optimizer with
      // a request-local reservation adapter, bounded by durable test admission.
      const DB={
        prepare(){return {bind(){return null;}};},
        async batch(){return [{meta:{changes:++attempts<=2?1:0}}];}
      };
      const output=await optimizeUpload({DB,IMAGES},image,kind);
      const variants=[];
      for(const [name,photo] of [['main',output],['thumbnail',output.thumbnail]]) {
        const key='_test/r2-integration/step71-fe5a120d/'+id+'/'+name+'.webp';
        const digest=sha(photo.buffer);
        keys.push(key);
        operations.puts++;
        await bucket.put(key,photo.buffer,{
          sha256:digest,storageClass:'Standard',httpMetadata:{contentType:'image/webp'}
        });
        operations.gets++;
        const saved=await bucket.get(key);
        const stored=saved&&new Uint8Array(await saved.arrayBuffer());
        if(!stored||saved.httpMetadata?.contentType!=='image/webp'||sha(stored)!==digest)
          fail(502,'test_integrity','R2 verification failed');
        assertMetadataFreeWebp(stored);
        variants.push({name,mime:photo.mime,width:photo.width,height:photo.height,bytes:photo.buffer.length,sha256:digest});
      }
      return json({id,attempts,operations,variants,wallMs:Math.round(performance.now()-started)});
    } catch(cause) {
      const response=error(cause);
      return json({id,attempts,operations,...await response.json()},response.status);
    } finally {
      try {
        if(keys.length) {
          operations.deletes++;
          await bucket.delete(keys);
          for(const key of keys) {
            operations.heads++;
            if(await bucket.head(key)) throw Error('Test cleanup failed for '+id);
          }
        }
      } finally {
        console.log(JSON.stringify({id,attempts,operations,wallMs:Math.round(performance.now()-started)}));
      }
    }
  }
}
