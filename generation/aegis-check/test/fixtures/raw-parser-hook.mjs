// Trusted test preload only. Production has no parser configuration switch.
import {registerHooks} from 'node:module';
import {channel} from 'node:diagnostics_channel';
import fs from 'node:fs';
const mode=process.env.AEGIS_RAW_TEST_MODE,log=process.env.AEGIS_RAW_TEST_LOG;
const actual=new URL('../../node_modules/oxc-parser/src-js/index.js',import.meta.url).href+'?raw-test-original';
const write=event=>{if(log)fs.appendFileSync(log,JSON.stringify({pid:process.pid,...event})+'\n');};
// Observe pinned upstream cache calls without changing allocation, cache or ownership behavior.
const ids=new WeakMap();let nextId=0;
globalThis.__aegisRawTestBuffer=(event,buffer,reused)=>{
 if(!ids.has(buffer))ids.set(buffer,++nextId);
 write({event,sourceHash:globalThis.__aegisRawTestSourceHash,bufferId:ids.get(buffer),bytes:buffer.buffer.byteLength,...(reused===undefined?{}:{reused})});
};
globalThis.__aegisRawTestRecord=write;
channel('littlepress.aegis.ast-profile').subscribe(profile=>write({event:'profile',profile,memory:process.memoryUsage(),peakRssBytes:process.resourceUsage().maxRSS*1024}));
registerHooks({resolve(specifier,context,next){if(specifier==='oxc-parser')return {url:'aegis-test:parser',shortCircuit:true};// The engine-failure regression used the operator engine selector before the scope split.
// With the selector gone, this preload supplies an unusable variant instead so the
// fixed installed engine still reports ENGINE_UNAVAILABLE.
if(process.env.AEGIS_RAW_TEST_ENGINE_FAILURE==='1'&&specifier==='@jitl/quickjs-singlefile-browser-release-sync')return {url:'aegis-test:broken-variant',shortCircuit:true};return next(specifier,context);},
 load(url,context,next){
  if(url.endsWith('/oxc-parser/src-js/raw-transfer/common.js')){
   const loaded=next(url,context);let source=String(loaded.source);
   for(const [from,to]of [
    ['const buffer = buffers.length > 0 ? buffers.pop() : createBuffer();',
     'const reused = buffers.length > 0; const buffer = reused ? buffers.pop() : createBuffer(); globalThis.__aegisRawTestBuffer("buffer-checkout", buffer, reused);'],
    ['export function returnBufferToCache(buffer) {',
     'export function returnBufferToCache(buffer) { globalThis.__aegisRawTestBuffer("buffer-return", buffer);'],
   ]){if(source.split(from).length!==2)throw Error('Pinned Oxc cache observation seam changed');source=source.replace(from,to);}
   return {...loaded,source};
  }
  if(url==='aegis-test:broken-variant')return {format:'module',shortCircuit:true,source:'export default {notARealVariant:true};'};
  if(url!=='aegis-test:parser')return next(url,context);
  return {format:'module',shortCircuit:true,source:`
 import * as actual from ${JSON.stringify(actual)};
 import {createHash} from 'node:crypto';
 import os from 'node:os';
 import {syncBuiltinESMExports} from 'node:module';
 // Simulate capability inputs only after the actual native parser has loaded on the real host.
 if(${JSON.stringify(mode)}==='unsupported-node')Object.defineProperty(process.versions,'node',{value:'22.11.0'});
 if(${JSON.stringify(mode)}==='node-floor')Object.defineProperty(process.versions,'node',{value:'22.12.0'});
 if(${JSON.stringify(mode)}==='unsupported-platform')Object.defineProperty(process,'arch',{value:'ia32'});
 if(${JSON.stringify(mode)}==='unsupported-endian'){os.endianness=()=> 'BE';syncBuiltinESMExports();}
 export * from ${JSON.stringify(actual)};
 export const visitorKeys=actual.visitorKeys;
 export function rawTransferSupported(){return ${JSON.stringify(mode)}==='unsupported'?false:actual.rawTransferSupported();}
 export function parseSync(filename,source,options){
  const raw=!!options?.experimentalRawTransfer,mode=${JSON.stringify(mode)},sourceHash=createHash('sha256').update(source).digest('hex');
  const record=event=>globalThis.__aegisRawTestRecord?.({sourceHash,...event});
  record({event:'parse',raw});globalThis.__aegisRawTestSourceHash=sourceHash;
  let result;
  try {
   if(raw&&mode==='throw-parse')throw new RangeError('Maximum call stack size exceeded');
   if(raw&&mode==='throw-deserialize')throw new TypeError('injected eager decoder failure');
   result=actual.parseSync(filename,source,options);
  } catch(error){record({event:'parse-throw',name:error.name});throw error;}
  finally{record({event:'parse-memory',raw,...process.memoryUsage()});}
  if(!raw)return result;
  let program;
  // Only stage-fault injection uses a wrapper; ordinary eager results pass through unchanged.
  if(!['throw-program','throw-scope','throw-rules'].includes(mode))return result;
  return {
   get program(){if(mode==='throw-program')throw new RangeError('Maximum call stack size exceeded');
    if(!program){program=result.program;
     if(mode==='throw-scope')Object.defineProperty(program.body[0],'type',{get(){throw new RangeError('Maximum call stack size exceeded');}});
     if(mode==='throw-rules'&&!program.body[1]?.expression)throw new RangeError('Maximum call stack size exceeded');
     if(mode==='throw-rules')Object.defineProperty(program.body[1].expression,'name',{get(){throw new RangeError('Maximum call stack size exceeded');}});
    }return program;},
   get errors(){return result.errors;},
   get comments(){return result.comments;},
   get module(){return result.module;}
  };
 }
 `};}});
