import {batch,fail,now} from './core.mjs';
import {inspectImage} from '../shared/image-validation.mjs';
import {checkRasterIntegrity} from './r2-image-validation.mjs';

const MAX_OUTPUT=10_000_000;
export const WEBP='image/webp';
const retainedChunks=new Set(['VP8X','ICCP','ALPH','VP8 ','VP8L']);

async function reserveAttempt(db,assertions) {
  const month=now().slice(0,7);
  const results=await batch(db,[...assertions,[
    `INSERT INTO r2_media_transform_usage(month,attempts) VALUES(?,1)
     ON CONFLICT(month) DO UPDATE SET attempts=attempts+1 WHERE attempts<4000`,month
  ]]);
  if(results.at(-1).meta.changes!==1) fail(503,'media_transform_limit','Image processing limit reached. Please try again later.');
}

async function readOutput(response,maxBytes) {
  if(!response.ok || response.headers.get('content-type')!==WEBP || !response.body) throw Error('Invalid WebP response');
  const reader=response.body.getReader(),chunks=[];
  let length=0;
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done) break;
      length+=value.byteLength;
      if(length>maxBytes) {
        await reader.cancel();
        throw Error('WebP response exceeds limit');
      }
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  if(chunks.length===1) return Buffer.from(chunks[0].buffer,chunks[0].byteOffset,length);
  return Buffer.concat(chunks,length);
}

// Rebuild the RIFF container without metadata/unknown chunks. The compressed
// image data and color profile are preserved, and metadata flags are cleared.
export function stripWebpMetadata(bytes) {
  const image=inspectImage(bytes,MAX_OUTPUT);
  if(image.mime!==WEBP) throw Error('Expected WebP');
  checkRasterIntegrity(bytes,image);
  const header=Buffer.from(bytes.subarray(0,12)),chunks=[header];
  let length=header.length, changed=false;
  for(let offset=12;offset<bytes.length;) {
    const tag=bytes.toString('latin1',offset,offset+4);
    const size=bytes.readUInt32LE(offset+4);
    const next=offset+8+size+(size%2);
    if(retainedChunks.has(tag)) {
      let chunk=bytes.subarray(offset,next);
      if(tag==='VP8X'&&(chunk[8]&0x0c)) {
        chunk=Buffer.from(chunk);
        chunk[8]&=~0x0c;
        changed=true;
      }
      chunks.push(chunk);
      length+=chunk.length;
    } else changed=true;
    offset=next;
  }
  if(!changed) return bytes;
  header.writeUInt32LE(length-8,4);
  return Buffer.concat(chunks,length);
}

function verifyDimensions(source,output,max) {
  const [long,short]=[Math.max(source.width,source.height),Math.min(source.width,source.height)];
  const [outLong,outShort]=[Math.max(output.width,output.height),Math.min(output.width,output.height)];
  const expectedLong=Math.min(max,long);
  const expectedShort=Math.max(1,expectedLong*short/long);
  if(outLong!==expectedLong||outShort>short||Math.abs(outShort-expectedShort)>=1) throw Error('Invalid WebP geometry');
}

async function transform(env,source,max,quality,assertions) {
  try {await reserveAttempt(env.DB,assertions);}
  catch(error) {
    if(/malformed JSON/i.test(error.message+' '+error.cause?.message))
      fail(409,'access_changed','Authentication or permissions changed. Please retry.');
    throw error;
  }
  let response;
  try {
    const stream=new ReadableStream({start(controller){controller.enqueue(source.buffer);controller.close();}});
    const output=await env.IMAGES.input(stream).transform({width:max,height:max,fit:'scale-down'})
      .output({format:WEBP,quality,anim:false});
    response=output.response();
  } catch(error) {
    // 9516 also covers provider failures. Require the confirmed decoder detail.
    if(error?.code===9516 && typeof error.message==='string' &&
      error.message.startsWith('IMAGES_TRANSFORM_ERROR 9516: Could not resize the image: error during decoding: Error while decoding the PNG image.')) {
      fail(422,'invalid_image','Image could not be decoded');
    }
    fail(503,'media_optimization_unavailable','Image processing temporarily unavailable');
  }
  try {
    if(!response) throw Error('Missing Images response');
    const buffer=stripWebpMetadata(await readOutput(response,max===400?1_000_000:4_000_000));
    const image=inspectImage(buffer,MAX_OUTPUT);
    checkRasterIntegrity(buffer,image);
    verifyDimensions(source,image,max);
    return {...image,buffer};
  } catch {
    fail(503,'media_optimization_unavailable','Image processing temporarily unavailable');
  }
}

export async function optimizeUpload(env,source,kind,assertions=[]) {
  if(!env.IMAGES) fail(503,'media_optimization_unavailable','Image processing temporarily unavailable');
  const primary=await transform(env,source,kind==='menu'?1000:1600,kind==='menu'?78:80,assertions);
  const thumbnail=await transform(env,source,400,72,assertions);
  return {...primary,thumbnail};
}
