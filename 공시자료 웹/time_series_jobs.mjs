import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {python,workspace,run,hash} from './engine.mjs';
import './public/series_settings.js';
import {detectInputFormat} from './input_formats.mjs';
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const specs=['에너지원별','용도별'],buildings=['43','56','75'];
export function validateSeries(body){
  if(!body||!['ebvs','bems'].includes(body.mode))throw fail('EVS 또는 BEMS 작업을 선택하세요.');
  const year=Number(body.year),month=Number(body.month);
  if(!Number.isInteger(year)||year<2015||year>2100||!Number.isInteger(month)||month<1||month>12)throw fail('기준 연월을 확인하세요.');
  let settings;try{settings=globalThis.SeriesSettings.normalize(body.mode,body.settings);}catch(e){throw fail(e.message);}
  const count=body.mode==='ebvs'?1:settings.buildings.length*2;
  if(!Array.isArray(body.inputs)||body.inputs.length!==count||body.inputs.some(id=>typeof id!=='string')||new Set(body.inputs).size!==body.inputs.length)throw fail(`원본 파일 ${count}개를 중복 없이 선택하세요.`);
  return {mode:body.mode,year,month,settings,period:`${year}${String(month).padStart(2,'0')}`,ids:body.inputs};
}
export function checkBemsNames(names,period,selectedBuildings=buildings){
  const found=new Set();
  for(const name of names){
    const m=name.normalize('NFC').match(/^(\d{6})_([1-9]\d{0,3})_(에너지원별|용도별)\.(xls|xlsx|csv|tsv)$/i);
    if(!m)throw fail(`BEMS 파일명 확인: ${name}. 예: ${period}_43_에너지원별.xls`);
    if(m[1]!==period)throw fail(`파일명 기준 연월이 ${period}와 다릅니다: ${name}`);
    const key=m[2]+'_'+m[3];if(found.has(key))throw fail('같은 동·종류의 BEMS 파일이 중복됐습니다: '+key);found.add(key);
  }
  const required=selectedBuildings.flatMap(b=>specs.map(s=>b+'_'+s));const missing=required.filter(key=>!found.has(key));if(missing.length||found.size!==required.length)throw fail('대상 동번호와 BEMS 파일을 확인하세요. 빠진 파일: '+missing.join(', '));
}
export async function seriesRoutes({data,inputsStore,json,readJson,atomicJson}){
  const root=path.join(data,'time-series'),jobs=new Map(),writes=new Map();await fs.mkdir(root,{recursive:true});let queue=Promise.resolve();
  function save(job){job.updatedAt=new Date().toISOString();const bytes=JSON.stringify(job,null,2);const task=(writes.get(job.id)??Promise.resolve()).catch(()=>{}).then(()=>atomicJson(path.join(job.work,'job.json'),bytes));writes.set(job.id,task);return task;}
  for(const id of await fs.readdir(root))try{
    const job=JSON.parse(await fs.readFile(path.join(root,id,'job.json'),'utf8'));if(!['ebvs','bems'].includes(job.mode))continue;
    if(['queued','running'].includes(job.status)){job.status='error';job.error='서버가 재시작되어 중단됐습니다. 파일을 다시 선택해 실행하세요.';job.step='재시작으로 중단';await save(job);}jobs.set(id,job);
  }catch{}
  const publicJob=job=>({id:job.id,mode:job.mode,year:job.year,month:job.month,status:job.status,progress:job.progress,step:job.step,error:job.error??null,createdAt:job.createdAt,report:job.report??null,files:job.status==='done'?[{name:job.report.zipName,url:`/api/series/jobs/${job.id}/download`}]:[]});
  function enqueue(job){queue=queue.catch(()=>{}).then(async()=>{
    job.status='running';job.step='원본을 읽고 시간별 CSV를 계산하고 있습니다.';job.progress=20;await save(job);
    try{
      await run(python,[path.join(workspace,'데이터 정리 코드','time_series_pipeline.py'),path.join(job.work,'config.json')],job,async()=>save(job));
      job.report=JSON.parse(await fs.readFile(path.join(job.work,'report.json'),'utf8'));job.outputHash=await hash(job.report.output);job.status='done';job.progress=100;job.step='ZIP 결과 생성 및 합계 검증 완료';
    }catch(e){job.status='error';job.step='자료 확인 필요';job.error=e.message;job.progress=0;}
    await save(job);
  });}
  return async(req,res,url)=>{
    if(url.pathname==='/api/series/unpack'&&req.method==='POST'){
      const body=await readJson(req);if(typeof body.input!=='string')throw fail('BEMS ZIP 파일을 선택하세요.');
      const lease=await inputsStore.acquire(body.input,'bemsZip',{claim:true});const uploaded=[];let consumed=false;
      const temp=path.join(data,'time-series-unpack',randomUUID());
      try{
        const task={log:'',step:'ZIP 파일 확인',progress:0};
        let parsed;try{parsed=JSON.parse(await run(python,[path.join(workspace,'데이터 정리 코드','bems_archive.py'),lease.asset.path,temp],task,async()=>{},60000));}catch(e){throw fail('BEMS ZIP 확인: '+e.message);}
        for(const item of parsed.files){
          const bytes=await fs.readFile(item.path);const format=detectInputFormat(bytes,'bems');const a=await inputsStore.upload('bems',item.name,bytes);a.format=format;uploaded.push(a);
        }
        consumed=true;json(res,201,{period:parsed.period,buildings:parsed.buildings,archiveName:lease.asset.name,files:uploaded.map(({id,name,size,format})=>({id,name,size,format}))});return true;
      }catch(e){for(const a of uploaded)await inputsStore.discard(a.id);throw e;}
      finally{
        await lease.release({consume:consumed});
        const base=path.resolve(data,'time-series-unpack'),resolved=path.resolve(temp);
        if(path.dirname(resolved)!==base)throw Error('Unsafe archive cleanup target');
        await fs.rm(resolved,{recursive:true,force:true});
      }
    }
    if(url.pathname==='/api/series/jobs'&&req.method==='GET'){
      const mode=url.searchParams.get('mode');json(res,200,[...jobs.values()].filter(j=>!mode||j.mode===mode).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,20).map(publicJob));return true;
    }
    if(url.pathname==='/api/series/jobs'&&req.method==='POST'){
      const input=validateSeries(await readJson(req)),leases=[];let consumed=false;
      try{
        for(const id of input.ids)leases.push(await inputsStore.acquire(id,input.mode,{claim:true}));
        if(input.mode==='bems')checkBemsNames(leases.map(l=>l.asset.name),input.period,input.settings.buildings);
        const id=randomUUID(),work=path.join(root,id);await fs.mkdir(path.join(work,'inputs'),{recursive:true});const inputs=[];
        for(let i=0;i<leases.length;i++){
          const a=leases[i].asset,dir=path.join(work,'inputs',String(i));await fs.mkdir(dir);const file=path.join(dir,a.name);await fs.copyFile(a.path,file);inputs.push({name:a.name.normalize('NFC'),path:file});
        }
        const config={mode:input.mode,year:input.year,month:input.month,settings:input.settings,work,inputs};await atomicJson(path.join(work,'config.json'),JSON.stringify(config));
        const job={id,...config,status:'queued',progress:0,step:'처리 대기',log:'',createdAt:new Date().toISOString()};jobs.set(id,job);await save(job);consumed=true;enqueue(job);json(res,202,publicJob(job));return true;
      }finally{for(const lease of leases)await lease.release({consume:consumed});}
    }
    const match=url.pathname.match(/^\/api\/series\/jobs\/([a-f0-9-]{36})(\/download)?$/);
    if(match&&req.method==='GET'){
      const job=jobs.get(match[1]);if(!job)throw fail('EVS/BEMS 작업을 찾을 수 없습니다.',404);
      if(!match[2]){json(res,200,publicJob(job));return true;}
      if(job.status!=='done')throw fail('완료한 ZIP 파일만 내려받을 수 있습니다.',409);
      let digest;try{digest=await hash(job.report.output);}catch{throw fail('결과 파일이 없습니다. 다시 실행하세요.',409);}
      if(digest!==job.outputHash)throw fail('결과 파일이 변경됐습니다. 다시 실행하세요.',409);
      const bytes=await fs.readFile(job.report.output);res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':`attachment; filename="${job.mode}-report.zip"; filename*=UTF-8''${encodeURIComponent(job.report.zipName)}`,'Cache-Control':'no-store'});res.end(bytes);return true;
    }
    return false;
  };
}
