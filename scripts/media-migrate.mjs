// The operator supplies an authenticated Super Admin session using stdin.
import {appendFile} from 'node:fs/promises';

const [mode='dry-run',originArg,report,...flags]=process.argv.slice(2);
if(!['dry-run','copy','verify','cleanup'].includes(mode)||!originArg||!report
    ||flags.some(flag=>!['--remote-approved','--cleanup-approved'].includes(flag))) {
  throw Error('Use media-migrate.mjs <dry-run|copy|verify|cleanup> <origin> <report.jsonl> [--remote-approved] [--cleanup-approved]');
}
const origin=new URL(originArg);
const local=['127.0.0.1','localhost','[::1]'].includes(origin.hostname);
if(!['http:','https:'].includes(origin.protocol)||origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash
    ||(!local&&(origin.protocol!=='https:'||!flags.includes('--remote-approved')))) {
  throw Error('Remote runs require HTTPS and --remote-approved');
}
if(mode==='cleanup'&&!flags.includes('--cleanup-approved')) throw Error('Separate --cleanup-approved required');
let supplied='';
process.stdin.setEncoding('utf8');
for await(const chunk of process.stdin) {
  supplied+=chunk;
  if(supplied.length>1024) throw Error('Session cookie is too long');
}
const session=supplied.trim();
if(!/^ls_session=[a-zA-Z0-9_-]+$/.test(session)) throw Error('Supply the ls_session cookie on stdin');

async function api(path,input) {
  for(let attempt=0;;attempt++) {
    const response=await fetch(new URL('/api/v1/admin/media/'+path,origin),{
      method:input?'POST':'GET',redirect:'error',
      headers:{Cookie:session,...(input?{'Content-Type':'application/json'}:{})},
      body:input?JSON.stringify(input):undefined
    });
    if(response.status===429 && attempt===0) {
      await response.body?.cancel();
      await new Promise(resolve=>setTimeout(resolve,61_000));
      continue;
    }
    if(!response.ok) {
      const data=await response.json().catch(()=>null);
      const error=Error(data?.error?.code||'request_failed');
      error.status=response.status;
      throw error;
    }
    return response.json();
  }
}

const totals={},cafeBytes=new Map();
await appendFile(report,JSON.stringify({mode,origin:origin.origin,started_at:new Date().toISOString()})+'\n',{mode:0o600});
for(const kind of ['photo','menu','historical','cafe']) {
  let after='';
  do {
    const page=await api('migration?'+new URLSearchParams({kind,after}));
    after=page.after;
    for(const row of page.rows) {
      let result;
      try {
        result=await api('migration',{kind,id:row.id,mode,
          ...(mode==='cleanup'?{confirm:'permanently-remove-verified-D1-image-bytes'}:{})});
      } catch(error) {
        if([401,403,429].includes(error.status)||!error.status) throw error;
        result={status:'failed',error:error.message};
      }
      totals[result.status]=(totals[result.status]||0)+1;
      if(result.status==='would_copy') cafeBytes.set(row.cafe_id,(cafeBytes.get(row.cafe_id)||0)+row.size);
      await appendFile(report,JSON.stringify({kind,...row,...result})+'\n');
    }
    console.log(JSON.stringify({kind,after,totals}));
  } while(after);
}
const {settings,scopes}=await api('usage');
const usage=new Map(scopes.map(({scope,bytes})=>[scope,bytes]));
const copyBytes=[...cafeBytes.values()].reduce((sum,bytes)=>sum+bytes,0);
const projectedLimitsExceeded=(usage.get('')||0)+copyBytes>settings.global_bytes
  || [...cafeBytes].some(([cafe,bytes])=>(usage.get(cafe)||0)+bytes>settings.cafe_bytes);
const summary={mode,totals,copyBytes,projectedLimitsExceeded,finished_at:new Date().toISOString()};
await appendFile(report,JSON.stringify(summary)+'\n');
console.log(JSON.stringify(summary));
if(totals.failed||projectedLimitsExceeded) process.exitCode=1;
