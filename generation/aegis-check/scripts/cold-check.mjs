import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
const started=performance.now();
const {AegisChecker,AEGIS_TARGET}=await import('@littlepress/generation-aegis-check');
const imported=performance.now();
const source=fs.readFileSync(process.argv[2],'utf8');
const checker=new AegisChecker();
try {
  const result=await checker.check({source,target:AEGIS_TARGET},{timeoutMs:1000});
  console.log(JSON.stringify({importMs:imported-started,insideProcessMs:performance.now()-started,result}));
} finally {await checker.close();}
