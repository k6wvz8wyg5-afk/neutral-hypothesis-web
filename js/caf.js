/* Bounded, offline LPCM CAF → Float32 WAV projection. Original CAF remains a source.
 * Supports ordinary mono/stereo constant-size LPCM packets only; no codec guesses.
 */
export class CAFConversionError extends Error {
  constructor(message, code = 'unsupported') { super(message); this.name = 'CAFConversionError'; this.code = code; }
}
const MAX_BYTES = 16 * 1024 * 1024;
const fail = (message, code) => { throw new CAFConversionError(message, code); };
const text = (bytes, start, length) => String.fromCharCode(...bytes.subarray(start, start + length));
async function sha256(bytes) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(v => v.toString(16).padStart(2, '0')).join(''); }
function ascii(view, offset, value) { for (let i=0;i<value.length;i++) view.setUint8(offset+i,value.charCodeAt(i)); }

export async function convertLPCMCAF(input, {maximumBytes = MAX_BYTES, maximumOutputBytes = MAX_BYTES} = {}) {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes <= 0 || maximumBytes > MAX_BYTES || !Number.isSafeInteger(maximumOutputBytes) || maximumOutputBytes <= 0 || maximumOutputBytes > MAX_BYTES) fail('CAF conversion limits must be positive and no greater than 16 MiB.', 'capacity');
  let bytes;
  if (input instanceof Blob) { if(input.size>maximumBytes) fail(`CAF is ${input.size} bytes; conversion limit is ${maximumBytes} bytes.`, 'capacity'); bytes = new Uint8Array(await input.arrayBuffer()); }
  else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
  else if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer,input.byteOffset,input.byteLength);
  else fail('Choose a CAF source file.');
  if(bytes.length>maximumBytes) fail(`CAF is ${bytes.length} bytes; conversion limit is ${maximumBytes} bytes.`, 'capacity');
  if(bytes.length<8 || text(bytes,0,4)!=='caff') fail('The retained CAF file has no valid CAF header.');
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(view.getUint16(4,false)!==1 || view.getUint16(6,false)!==0) fail('This CAF version/flags are not supported by the offline LPCM adapter.');
  let offset=8,description=null,data=null,chunks=0;
  while(offset<bytes.length) {
    if(++chunks>4096 || offset+12>bytes.length) fail('CAF chunk structure is invalid or too large.');
    const kind=text(bytes,offset,4),sizeBig=view.getBigInt64(offset+4,false),start=offset+12;
    let size;
    if(sizeBig===-1n && kind==='data') size=bytes.length-start;
    else { if(sizeBig<0n || sizeBig>BigInt(bytes.length-start)) fail(`CAF ${kind} chunk is truncated or has an unsupported length.`);size=Number(sizeBig); }
    if(kind==='desc') {
      if(description || size!==32) fail('CAF needs exactly one 32-byte audio description.');
      description={sampleRate:view.getFloat64(start,false),format:text(bytes,start+8,4),flags:view.getUint32(start+12,false),bytesPerPacket:view.getUint32(start+16,false),framesPerPacket:view.getUint32(start+20,false),channels:view.getUint32(start+24,false),bits:view.getUint32(start+28,false)};
    } else if(kind==='data') {
      if(data || size<4) fail('CAF needs one complete audio-data chunk.');
      // The edit count is container metadata, not an audio sample.
      data={start:start+4,bytes:size-4,editCount:view.getUint32(start,false)};
    }
    offset=start+size;
  }
  if(!description || !data) fail('CAF audio description or audio-data chunk is missing.');
  const d=description;
  if(d.format!=='lpcm') fail(`CAF codec ${d.format} needs a codec-specific conversion; the original is preserved for download.`);
  if(!Number.isFinite(d.sampleRate) || !Number.isInteger(d.sampleRate) || d.sampleRate<8000 || d.sampleRate>192000 || ![1,2].includes(d.channels)) fail('Only 8–192 kHz mono/stereo LPCM CAF is supported; original channels/rate were not changed.');
  if((d.flags & ~3)!==0) fail('CAF LPCM flags are unsupported; no sample packing was guessed.');
  const isFloat=Boolean(d.flags&1),littleEndian=Boolean(d.flags&2);
  if((isFloat && ![32,64].includes(d.bits)) || (!isFloat && ![8,16,24,32].includes(d.bits))) fail('CAF LPCM sample depth is unsupported.');
  const bytesPerSample=d.bits/8,frameBytes=bytesPerSample*d.channels;
  if(d.framesPerPacket!==1 || d.bytesPerPacket!==frameBytes || data.bytes%frameBytes!==0) fail('CAF packet/interleaving layout is unsupported; no channels or frames were dropped.');
  const frames=data.bytes/frameBytes,outputBytes=56+frames*d.channels*4;
  if(frames===0) fail('CAF has no complete audio frames.');
  if(outputBytes>maximumOutputBytes) fail(`Derived WAV would be ${outputBytes} bytes; the web per-file limit is ${maximumOutputBytes} bytes.`, 'capacity');
  const output=new Uint8Array(outputBytes),wav=new DataView(output.buffer);
  ascii(wav,0,'RIFF');wav.setUint32(4,outputBytes-8,true);ascii(wav,8,'WAVE');ascii(wav,12,'fmt ');wav.setUint32(16,16,true);wav.setUint16(20,3,true);wav.setUint16(22,d.channels,true);wav.setUint32(24,d.sampleRate,true);wav.setUint32(28,d.sampleRate*d.channels*4,true);wav.setUint16(32,d.channels*4,true);wav.setUint16(34,32,true);ascii(wav,36,'fact');wav.setUint32(40,4,true);wav.setUint32(44,frames,true);ascii(wav,48,'data');wav.setUint32(52,outputBytes-56,true);
  for(let i=0;i<frames*d.channels;i++) {
    const at=data.start+i*bytesPerSample;let sample;
    if(isFloat) sample=d.bits===32?view.getFloat32(at,littleEndian):view.getFloat64(at,littleEndian);
    else if(d.bits===8) sample=view.getInt8(at)/128;
    else if(d.bits===16) sample=view.getInt16(at,littleEndian)/32768;
    else if(d.bits===32) sample=view.getInt32(at,littleEndian)/2147483648;
    else {let value=littleEndian?view.getUint8(at)|(view.getUint8(at+1)<<8)|(view.getUint8(at+2)<<16):(view.getUint8(at)<<16)|(view.getUint8(at+1)<<8)|view.getUint8(at+2);if(value&0x800000)value-=0x1000000;sample=value/8388608;}
    if(!Number.isFinite(sample) || !Number.isFinite(Math.fround(sample))) fail('CAF contains a nonfinite or unrepresentable sample; no silent replacement was made.');
    wav.setFloat32(56+i*4,sample,true);
  }
  const metadata={sourceSHA256:await sha256(bytes),sourceBytes:bytes.length,wavSHA256:await sha256(output),wavBytes:output.length,sampleRate:d.sampleRate,channels:d.channels,frames,sourceBits:d.bits,sourceFloat:isFloat,sourceEndian:littleEndian?'little':'big',outputFormat:'WAV Float32 little-endian; frame count/channel order retained; integer/Float64 samples represented at Float32 precision',adapterVersion:'offline-lpcm-caf-1',qualification:'Engineering format conversion; not audio or musical-quality qualification'};
  return {blob:new Blob([output],{type:'audio/wav'}),bytes:output,metadata};
}
