import {MediaUploadParser} from './media-upload-parser.mjs';
import {fail,json} from './core.mjs';

// The existing AppBackend parses media requests in one isolate. Hold the slot
// until the write finishes, including any Images or R2 work after parsing.
let uploadInProgress=false;
export async function withMediaUpload(request,operation) {
  if(uploadInProgress) {
    void request.body?.cancel().catch(()=>{});
    return json({error:{code:'media_upload_busy',message:'Another image upload is in progress. Please retry.'}},
      503,{'Retry-After':'2'});
  }
  uploadInProgress=true;
  try {return await operation();}
  finally {uploadInProgress=false;}
}

export async function readMediaUpload(request,limit) {
  if(!/^application\/json\b/i.test(request.headers.get('content-type')||''))
    fail(415,'unsupported_media_type','Content-Type must be application/json');
  const declared=Number(request.headers.get('content-length'));
  if(declared>limit) {
    void request.body?.cancel().catch(()=>{});
    fail(413,'payload_too_large','Request too large');
  }
  const reader=request.body?.getReader();
  if(!reader) return {};
  const parser=new MediaUploadParser(limit);
  let size=0,timedOut=false;
  const timeout=setTimeout(()=>{
    timedOut=true;
    void reader.cancel().catch(()=>{});
  },60_000);
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(timedOut) fail(408,'media_upload_timeout','Image upload timed out');
      if(done) break;
      size+=value.byteLength;
      if(size>limit) {
        void reader.cancel().catch(()=>{});
        fail(413,'payload_too_large','Request too large');
      }
      parser.write(value);
    }
    return parser.finish();
  } catch(error) {
    void reader.cancel().catch(()=>{});
    throw error;
  } finally {
    clearTimeout(timeout);
    reader.releaseLock();
  }
}
