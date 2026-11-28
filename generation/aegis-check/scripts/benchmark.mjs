import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { AegisChecker, AEGIS_TARGET } from '@littlepress/generation-aegis-check';
import { literalFrame, sizedSource } from './samples.mjs';

const args=process.argv.slice(2);
if(args[0]==='--')args.shift();
if(args.length>1)throw new Error('Usage: pnpm benchmark [output-directory]');
const output=path.resolve(args[0]??'../../build/aegis-program-check');
fs.mkdirSync(output,{recursive:true});
const iterations=30;
const cases=[{name:'small-literal',source:literalFrame},
  ...[10,100,900].map(k=>({name:`${k}KiB`,source:sizedSource(k*1024)})),
  {name:'900KiB-dense',source:sizedSource(900*1024,{dense:true})},
  {name:'900KiB-malformed',source:sizedSource(900*1024,{malformed:true})},
  {name:'malformed-depth',source:'('.repeat(20_000)+';'},
  {name:'over-budget-ascii',source:' '.repeat(1_048_577)},
  {name:'over-budget-utf8',source:'//'+ '界'.repeat(Math.ceil(1_048_576/3))},
  {name:'infinite-loop-static',source:'for(;;){}'},
  {name:'unhandled-rejection-static',source:'Promise.reject("unhandled");'},
];
for (const name of ['relationships','city-walk','neon-breaker','snake']) cases.push({name,source:fs.readFileSync(new URL(`../../../ui-foundation/aegis/runtime/examples/${name}.js`,import.meta.url),'utf8')});
function stats(values){
  const v=values.filter(Number.isFinite).sort((a,b)=>a-b);
  return {n:v.length,missing:values.length-v.length,p50:v.length?v[Math.ceil(v.length*.5)-1]:null,
    p95:v.length?v[Math.ceil(v.length*.95)-1]:null,max:v.at(-1)??null};
}
function summarize(samples,wallTimes){
  return {wallMs:stats(wallTimes),
    stages:Object.fromEntries(['sourceMs','parseMs','astMs','rulesMs','engineLoadMs','compileMs','totalMs'].map(key=>[key,stats(samples.map(x=>x.timings[key]))])),
    transport:Object.fromEntries(['queueMs','processStartupMs','ipcMs','totalMs'].map(key=>[key,stats(samples.map(x=>x.transport?.[key]))]))};
}
async function measured(checker,source,timeoutMs=1000){
  const start=performance.now();
  const result=await checker.check({source,target:AEGIS_TARGET},{timeoutMs});
  return {result,wallMs:performance.now()-start};
}
const implementation=createHash('sha256');
for(const name of fs.readdirSync('src/aegis').sort())implementation.update(name).update(fs.readFileSync(path.join('src/aegis',name)));
const report={implementationSha256:implementation.digest('hex'),dependencies:JSON.parse(fs.readFileSync('package.json','utf8')).dependencies,
  environment:{node:process.version,os:os.release(),platform:os.platform(),cpu:os.cpus()[0].model,arch:os.arch()},iterations,
  scope:'Wall time includes all requests, including early source rejection with no transport record. IPC is a residual estimate including parent scheduling. Warm means a reused worker with processStartupMs===0; restarted workers are retained separately. Cold outer process/import/first request and all null interrupted stages are retained. No source execution, timeout/outlier removal or 100ms guarantee.',cases:[]};
for(const item of cases){
  const file=path.join(output,item.name+'.js');fs.writeFileSync(file,item.source);
  const checker=new AegisChecker();
  const samples=[],wallTimes=[];
  try{
    const initial=await measured(checker,item.source);
    const first=initial.result;
    for(let i=0;i<iterations;i++){
      const sample=await measured(checker,item.source);samples.push(sample.result);wallTimes.push(sample.wallMs);
    }
    const {wallMs,stages,transport}=summarize(samples,wallTimes);
    const warmIndices=samples.flatMap((sample,i)=>sample.transport?.processStartupMs===0?[i]:[]);
    const warm=summarize(warmIndices.map(i=>samples[i]),warmIndices.map(i=>wallTimes[i]));
    const cold=[];
    if(['small-literal','10KiB','100KiB','900KiB'].includes(item.name))for(let i=0;i<5;i++){
      const start=performance.now();
      const r=spawnSync(process.execPath,['scripts/cold-check.mjs',file],{encoding:'utf8',timeout:5000});
      let payload;
      try{payload=JSON.parse(r.stdout);}catch{payload={error:r.error?.code??'cold_process_failed',stdout:r.stdout,stderr:r.stderr};}
      cold.push({wallMs:performance.now()-start,exit:r.status,signal:r.signal,...payload});
    }
    const summary={name:item.name,bytes:Buffer.byteLength(item.source),first,firstWallMs:initial.wallMs,wallMs,stages,transport,warm,
      reusedWorkerSamples:warmIndices.length,restartedWorkerSamples:samples.filter(x=>x.transport?.processStartupMs>0).length,
      coldWallMs:stats(cold.map(x=>x.wallMs)),coldImportMs:stats(cold.map(x=>x.importMs)),coldInsideProcessMs:stats(cold.map(x=>x.insideProcessMs)),
      coldRequest:summarize(cold.filter(x=>x.result).map(x=>x.result),cold.filter(x=>x.result).map(x=>x.result.transport?.totalMs)),
      statuses:Object.fromEntries(['ok','invalid','unchecked'].map(s=>[s,samples.filter(x=>x.status===s).length])),over100ms:wallTimes.filter(x=>x>100).length,
      timeouts:samples.filter(x=>x.unchecked.some(d=>d.code==='VALIDATION_TIMEOUT')).length};
    report.cases.push(summary);
    fs.writeFileSync(path.join(output,item.name+'.json'),JSON.stringify({summary,samples,wallTimes,cold},null,2)+'\n');
    fs.writeFileSync(path.join(output,'benchmark.json'),JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({name:item.name,statuses:summary.statuses,p95:wallMs.p95,max:wallMs.max,warmSamples:warmIndices.length,over100ms:summary.over100ms,firstCode:first.diagnostics[0]?.code??first.unchecked[0]?.code}));
  }finally{await checker.close();}
}
const queuedChecker=new AegisChecker();
try{
  await queuedChecker.check({source:literalFrame,target:AEGIS_TARGET});
  const queued=await Promise.all(Array.from({length:8},()=>measured(queuedChecker,sizedSource(100*1024))));
  report.queueSamples=queued.map(x=>x.result);
  report.queueWallTimes=queued.map(x=>x.wallMs);
  report.queueSummary=summarize(report.queueSamples,report.queueWallTimes);
  const timed=await measured(queuedChecker,sizedSource(900*1024),1);
  report.timeoutSample=timed.result;report.timeoutWallMs=timed.wallMs;
}finally{await queuedChecker.close();}
fs.writeFileSync(path.join(output,'benchmark.json'),JSON.stringify(report,null,2)+'\n');
