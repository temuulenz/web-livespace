// Additional integrity checks for original-format Worker uploads. The common
// validator has already bounded the dimensions and verified container offsets.
const CRC_TABLE=Uint32Array.from({length:256},(_,index)=>{
  let crc=index;
  for(let bit=0;bit<8;bit++) crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  return crc;
});
const PNG_DEPTHS={0:[1,2,4,8,16],2:[8,16],3:[1,2,4,8],4:[8,16],6:[8,16]};
function invalid() {throw Error('image_structure');}

function checkPng(bytes) {
  const color=bytes[25];
  if(!PNG_DEPTHS[color]?.includes(bytes[24])||bytes[26]||bytes[27]||bytes[28]>1) invalid();
  let palette=false,data=false,dataEnded=false,dataBytes=0;
  for(let offset=8;offset<bytes.length;) {
    const size=bytes.readUInt32BE(offset);
    const chunk=bytes.toString('latin1',offset+4,offset+8);
    const end=offset+8+size;
    let crc=0xffffffff;
    for(let i=offset+4;i<end;i++) crc=CRC_TABLE[(crc^bytes[i])&255]^(crc>>>8);
    if(((crc^0xffffffff)>>>0)!==bytes.readUInt32BE(end)) invalid();
    if(!/^[A-Za-z]{4}$/.test(chunk)||['acTL','fcTL','fdAT'].includes(chunk)) invalid();
    if((bytes[offset+4]&32)===0&&!['IHDR','PLTE','IDAT','IEND'].includes(chunk)) invalid();
    if(chunk==='IHDR'&&offset!==8) invalid();
    if(chunk==='PLTE') {
      if(palette||data||color===0||color===4||!size||size%3||size>768) invalid();
      palette=true;
    }
    if(chunk==='IDAT') {
      if(dataEnded||(color===3&&!palette)) invalid();
      data=true;
      dataBytes+=size;
    } else if(data) dataEnded=true;
    offset=end+4;
  }
  if(dataBytes<6) invalid();
}

function checkJpeg(bytes) {
  let offset=2;
  while(offset<bytes.length-2) {
    if(bytes[offset++]!==0xff) invalid();
    while(bytes[offset]===0xff) offset++;
    const marker=bytes[offset++];
    const length=bytes.readUInt16BE(offset);
    if(marker===0xda) {
      const components=bytes[offset+2];
      if(components<1||components>4||length!==6+components*2||offset+length>=bytes.length-2) invalid();
      return;
    }
    offset+=length;
  }
  invalid();
}

function checkWebP(bytes,{width,height}) {
  let frame=0;
  for(let offset=12;offset<bytes.length;) {
    const chunk=bytes.toString('latin1',offset,offset+4);
    const size=bytes.readUInt32LE(offset+4),data=offset+8;
    if(chunk==='VP8X') {
      if(offset!==12||size!==10||bytes[data]&0xc3
        ||bytes.readUIntLE(data+4,3)+1!==width||bytes.readUIntLE(data+7,3)+1!==height) invalid();
    }
    if(chunk==='VP8 '||chunk==='VP8L') {
      if(size<=(chunk==='VP8 '?10:5)||++frame!==1) invalid();
    }
    if(size%2 && bytes[data+size]!==0) invalid();
    offset=data+size+(size%2);
  }
  if(frame!==1) invalid();
}

export function checkRasterIntegrity(bytes,metadata) {
  if(metadata.ext==='png') checkPng(bytes);
  if(metadata.ext==='jpg') checkJpeg(bytes);
  if(metadata.ext==='webp') checkWebP(bytes,metadata);
}
