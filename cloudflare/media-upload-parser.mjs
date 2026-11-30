import {fail} from './core.mjs';

export const MEDIA_METADATA_BYTES=65_536;
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const digits=new Int8Array(128).fill(-1);
for(let i=0;i<alphabet.length;i++) digits[alphabet.charCodeAt(i)]=i;
const prefixes=new Map(['image/jpeg','image/png','image/webp'].map(mime=>['data:'+mime+';base64,',mime]));
const escapes={34:34,47:47,92:92,98:8,102:12,110:10,114:13,116:9};
const malformed=()=>fail(400,'bad_request','Malformed JSON object');
const invalidImage=()=>fail(422,'invalid_image','Expected a supported JPEG, PNG or WebP image');
const oversized=()=>fail(413,'payload_too_large','Request too large');
const whitespace=byte=>byte===32||byte===9||byte===10||byte===13;

class ImageString {
  constructor(arena,start) {
    this.arena=arena;
    this.start=start;
    this.end=start;
    this.prefix='';
    this.quad=new Int8Array(4);
    this.count=0;
    this.padded=false;
    this.escape=false;
    this.hexLeft=0;
  }
  push(byte) {
    if(this.hexLeft) {
      const n=byte>=48&&byte<=57?byte-48:byte>=65&&byte<=70?byte-55:byte>=97&&byte<=102?byte-87:-1;
      if(n<0) malformed();
      this.hex=(this.hex<<4)|n;
      if(--this.hexLeft) return false;
      byte=this.hex;
    } else if(this.escape) {
      this.escape=false;
      if(byte===117) {
        this.hexLeft=4;
        this.hex=0;
        return false;
      }
      byte=escapes[byte];
      if(byte===undefined) malformed();
    } else {
      if(byte===34) return true;
      if(byte===92) {
        this.escape=true;
        return false;
      }
      if(byte<32) malformed();
    }
    if(!this.mime) {
      if(byte>127||this.prefix.length>=24) invalidImage();
      this.prefix+=String.fromCharCode(byte);
      if(byte===44) {
        this.mime=prefixes.get(this.prefix);
        if(!this.mime) invalidImage();
      }
      return false;
    }
    if(this.padded||byte>127) invalidImage();
    const digit=byte===61?-2:digits[byte];
    if(digit===-1) invalidImage();
    this.quad[this.count++]=digit;
    if(this.count===4) this.decodeQuad();
    return false;
  }
  decodeQuad() {
    const a=this.quad[0],b=this.quad[1],c=this.quad[2],d=this.quad[3];
    if(a<0||b<0||c===-2&&(d!==-2||(b&15))||d===-2&&c>=0&&(c&3)) invalidImage();
    const bytes=c<0?1:d<0?2:3;
    if(this.end+bytes>this.arena.length) oversized();
    this.arena[this.end++]=(a<<2)|(b>>4);
    if(bytes>1) this.arena[this.end++]=(b<<4)|(c>>2);
    if(bytes>2) this.arena[this.end++]=(c<<6)|d;
    this.count=0;
    this.padded=bytes!==3;
  }
  finish() {
    if(!this.mime||this.count||this.end===this.start) invalidImage();
    return {mime:this.mime,buffer:this.arena.subarray(this.start,this.end)};
  }
}

// Only top-level image and direct photos[] entries are decoded. Retain their
// empty JSON string placeholders so JSON.parse still validates the grammar.
export class MediaUploadParser {
  constructor(limit) {
    this.decoder=new TextDecoder('utf-8',{fatal:true});
    this.metadata=Buffer.allocUnsafe(Math.min(limit,MEDIA_METADATA_BYTES));
    this.capacity=Math.ceil(limit*3/4);
    this.length=0;
    this.offset=0;
    this.frames=[];
    this.photos=new Map();
    this.seen=new Set();
    this.expectKey=false;
  }
  save(byte) {
    if(this.length===this.metadata.length) oversized();
    this.metadata[this.length++]=byte;
  }
  write(bytes) {
    for(const byte of bytes) this.push(byte);
  }
  push(byte) {
    if(this.image) {
      if(!this.image.push(byte)) return;
      const value=this.image.finish();
      this.offset=this.image.end;
      if(this.imageIndex==null) this.single=value;
      else this.photos.set(this.imageIndex,value);
      this.image=null;
      this.save(byte);
      return;
    }
    if(this.inString) {
      this.save(byte);
      if(this.escaped) this.escaped=false;
      else if(byte===92) this.escaped=true;
      else if(byte===34) {
        this.inString=false;
        if(this.keyStart!=null) {
          try {this.key=JSON.parse(this.decoder.decode(this.metadata.subarray(this.keyStart,this.length)));}
          catch {malformed();}
          if(['image','photos'].includes(this.key)) {
            if(this.seen.has(this.key)) malformed();
            this.seen.add(this.key);
          }
          this.keyStart=null;
          this.expectKey=false;
        }
      }
      return;
    }
    const depth=this.frames.length,frame=this.frames.at(-1);
    const root=depth===1&&frame.type===123;
    const rootValue=root&&this.expectValue&&!whitespace(byte);
    this.save(byte);
    if(rootValue) this.expectValue=false;
    if(byte===34) {
      if((rootValue&&this.key==='image') || frame?.photos) {
        if(frame.photos && frame.index>=4) fail(422,'invalid_image','Too many images');
        this.arena??=Buffer.allocUnsafe(this.capacity);
        this.imageIndex=frame.photos?frame.index:null;
        this.image=new ImageString(this.arena,this.offset);
      } else {
        this.inString=true;
        if(root&&this.expectKey) this.keyStart=this.length-1;
      }
    } else if(byte===123||byte===91) {
      if(depth>=32) malformed();
      this.frames.push({type:byte,photos:byte===91&&rootValue&&this.key==='photos',index:0});
      if(!depth) this.expectKey=true;
    } else if(byte===125||byte===93) {
      if(!frame||frame.type!==(byte===125?123:91)) malformed();
      this.frames.pop();
    } else if(byte===58&&root) {
      this.expectValue=true;
    } else if(byte===44) {
      if(root) this.expectKey=true;
      if(frame?.photos) frame.index++;
    }
  }
  finish() {
    if(this.image||this.inString||this.frames.length) malformed();
    let value;
    try {value=JSON.parse(this.decoder.decode(this.metadata.subarray(0,this.length)));}
    catch {malformed();}
    if(!value||typeof value!=='object'||Array.isArray(value)) malformed();
    if(this.single) value.image=this.single;
    for(const [index,photo] of this.photos) value.photos[index]=photo;
    return value;
  }
}
