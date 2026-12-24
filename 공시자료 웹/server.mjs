import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { appRoot, workspace, python, spreadsheetEngine, hash, validateInput, locatePeriod, verifyFinalFiles, plan, apply } from './engine.mjs';
import {preserveBaseline} from './baseline_files.mjs';
import {InputFiles} from './input_files.mjs';
import {allowedFormats,detectInputFormat} from './input_formats.mjs';
import {seriesRoutes} from './time_series_jobs.mjs';
import {deploymentConfig,accessControl} from './deployment_security.mjs';

const deployment=deploymentConfig();const access=accessControl(deployment);

const data=path.resolve(process.env.ENERGY_APP_DATA??path.join(appRoot,'.data'));
await fs.mkdir(path.join(data,'uploads'),{recursive:true});await fs.mkdir(path.join(data,'jobs'),{recursive:true});
const {port,origin}=deployment;
const token=randomBytes(32).toString('hex');
const statePath=path.join(data,'state.json');
let state;
try{state=JSON.parse(await fs.readFile(statePath,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;state={assets:{},defaults:{},revision:0};}
let saving=Promise.resolve();
async function atomicJson(file,content){
  const temporary=file+'.'+randomUUID()+'.tmp';
  try{
    await fs.writeFile(temporary,content,{encoding:'utf8',flush:true});
    for(let attempt=0;;attempt++){
      try{await fs.rename(temporary,file);break;}catch(e){if(attempt>=4||!['EPERM','EBUSY','EACCES'].includes(e.code))throw e;await new Promise(r=>setTimeout(r,10*(attempt+1)));}
    }
  }finally{await fs.unlink(temporary).catch(e=>{if(e.code!=='ENOENT')throw e;});}
}
function persist(){const content=JSON.stringify(state,null,2);saving=saving.catch(()=>{}).then(()=>atomicJson(statePath,content));return saving;}
const allowed=allowedFormats;
function error(message,status=400){return Object.assign(new Error(message),{status});}
const safeName=name=>path.basename(String(name).replaceAll('\\','/')).replace(/[\x00-\x1f<>:"/\\|?*]/g,'_').slice(0,180);
const idFor=file=>createHash('sha256').update(file).digest('hex').slice(0,24);
for(const directory of ['가스','전기']) {
  if(deployment.deployed)continue;
  const dir=path.join(workspace,directory);
  for(const entry of await fs.readdir(dir,{withFileTypes:true}).catch(()=>[])) {
    if(!entry.isFile()||entry.name.startsWith('~$')||!entry.name.endsWith('.xlsx'))continue;
    const kind=entry.name.includes('통합시트')?'master':entry.name.includes('도시가스 분배')?'sfims':entry.name.includes('전력사용량정리')?'summary':null;
    if(!kind||kind==='master'||state.assets[state.defaults[kind]])continue;
    const file=path.join(dir,entry.name);const stat=await fs.stat(file);const id=idFor(file);
    if(!state.assets[id]||!await fs.access(state.assets[id].path).then(()=>true,()=>false))state.assets[id]={id,kind,name:entry.name,path:file,size:stat.size,createdAt:stat.mtime.toISOString(),source:'기존 기준 파일'};
  }
}
for(const kind of ['sfims','summary']) {
  if(!state.assets[state.defaults[kind]])state.defaults[kind]=Object.values(state.assets).filter(a=>a.kind===kind).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0]?.id??'';
  const id=state.defaults[kind];if(id)state.assets[id]=await preserveBaseline(state.assets[id],kind,data);
}
await persist();
const inputsStore=new InputFiles(data,state,persist);await inputsStore.init();
const handleSeries=await seriesRoutes({data,inputsStore,json,readJson,atomicJson});
setInterval(()=>inputsStore.sweep().catch(e=>console.error('Temporary upload cleanup:',e.message)),15*60000).unref();
const jobs=new Map();
const interruptedJobs=[];
for(const id of await fs.readdir(path.join(data,'jobs'))) {
  try {const job=JSON.parse(await fs.readFile(path.join(data,'jobs',id,'job.json'),'utf8'));if(['running','queued','applying'].includes(job.status)){job.status='error';job.step='재시작으로 작업 중단';job.progress=0;job.error='프로그램이 재시작되어 작업이 중단됐습니다. 새 작업으로 다시 검토하세요.';interruptedJobs.push(job);}jobs.set(id,job);}catch{}
}
let queue=Promise.resolve();
const publicAsset=a=>a?{id:a.id,kind:a.kind,name:a.name,size:a.size,format:a.format,source:a.source,available:a.available??true}:null;
function files(job) {
  const names=[];
  if(job.status==='done')names.push({key:'master',name:path.basename(job.config.outputMaster),label:'통합시트 결과',path:job.config.outputMaster});
  if(['ready','done'].includes(job.status)) {
    if(job.config.summaryOutput)names.push({key:'summary',name:path.basename(job.config.summaryOutput),label:'전력사용량정리',path:job.config.summaryOutput});
    names.push({key:'review',name:'검토목록.xlsx',label:'전체 동별 검토 엑셀',path:path.join(job.config.work,'검토목록.xlsx')});
    if(job.config.mode!=='both')names.push({key:'csv',name:'동별비교.csv',label:'동별 비교 CSV',path:path.join(job.config.work,'comparison.csv')});
  }
  return names;
}
const publicJob=job=>({id:job.id,mode:job.config.mode,year:job.config.year,month:job.config.month,inputMasterName:path.basename(job.config.inputs.master),status:job.status,step:job.step,progress:job.progress,error:job.error??null,log:job.status==='error'?job.log.slice(-6000):'',createdAt:job.createdAt,updatedAt:job.updatedAt,report:job.report??null,verification:job.verification??null,files:files(job).map(({path,...f})=>({...f,url:`/api/jobs/${job.id}/download/${f.key}`}))});
const jobWrites=new Map();
function saveJob(job){
  job.updatedAt=new Date().toISOString();const content=JSON.stringify(job,null,2);
  const pending=(jobWrites.get(job.id)??Promise.resolve()).catch(()=>{}).then(()=>atomicJson(path.join(job.config.work,'job.json'),content));
  jobWrites.set(job.id,pending);return pending;
}
await Promise.all(interruptedJobs.map(saveJob));
function enqueue(job,operation) {
  queue=queue.catch(()=>{}).then(async()=>{
    job.status=operation==='plan'?'running':'applying';await saveJob(job);
    try {await (operation==='plan'?plan:apply)(job,async()=>saveJob(job));job.status=operation==='plan'?'ready':'done';}
    catch(e){job.status='error';job.error=String(e.message??e);job.step='작업 중단 · 원본은 보존되었습니다';}
    await saveJob(job);
  });
}
function json(res,status,value){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));}
async function readBody(req,limit=65536){
  if(Number(req.headers['content-length']??0)>limit)throw error('파일이 너무 큽니다. 파일당 32MB, 요청당 64MB 이하로 넣어주세요.',413);
  const parts=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>limit)throw error('요청 크기 제한을 초과했습니다.',413);parts.push(chunk);}
  return Buffer.concat(parts);
}
async function readJson(req){try{const value=JSON.parse((await readBody(req)).toString('utf8'));if(!value||typeof value!=='object'||Array.isArray(value))throw error('요청 형식이 올바르지 않습니다.');return value;}catch(e){if(e.status)throw e;throw error('요청 형식이 올바르지 않습니다.');}}
function auth(req) {
  if(!String(req.headers.cookie??'').split(';').some(x=>x.trim()===`energy-session=${token}`))throw error('화면을 새로고침한 뒤 다시 시도하세요.',401);
  if(req.method!=='GET' && req.headers['x-local-token']!==token)throw error('잘못된 요청입니다.',403);
}
const exists=file=>fs.access(file).then(()=>true,()=>false);
const layoutCache=new Map();
const server=http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  try {
    const url=new URL(req.url,origin);const pathname=url.pathname;
    if(req.method==='GET'&&pathname==='/api/health')return json(res,200,{app:'energy-disclosure-local',ready:true});
    access.request(req);
    if(req.method==='POST'&&pathname==='/api/login'){
      const input=await readJson(req);res.setHeader('Set-Cookie',access.login(req,input.password));return json(res,200,{authenticated:true});
    }
    if(req.method==='POST'&&pathname==='/api/logout'){
      if(!access.loggedIn(req))throw error('로그인이 필요합니다.',401);auth(req);res.setHeader('Set-Cookie',access.logout(req));return json(res,200,{loggedOut:true});
    }
    const loginFile={'/login':'login.html','/login.js':'login.js','/login.css':'login.css'}[pathname];
    if(req.method==='GET'&&loginFile){
      const bytes=await fs.readFile(path.join(appRoot,'public',loginFile));res.writeHead(200,{'Content-Type':loginFile.endsWith('.html')?'text/html; charset=utf-8':loginFile.endsWith('.js')?'application/javascript; charset=utf-8':'text/css; charset=utf-8','Cache-Control':'no-store'});return res.end(bytes);
    }
    if(!access.loggedIn(req)){
      if(req.method==='GET'&&!pathname.startsWith('/api/')){res.writeHead(302,{'Location':'/login','Cache-Control':'no-store'});return res.end();}
      throw Object.assign(error('로그인이 필요합니다. 화면을 새로고침하세요.',401),{loginRequired:true});
    }
    const staticFile={'/':'index.html','/app.js':'app.js','/styles.css':'styles.css','/series_settings.js':'series_settings.js','/time_series.js':'time_series.js'}[pathname];
    if(req.method==='GET'&&staticFile) {
      let body=await fs.readFile(path.join(appRoot,'public',staticFile));
      if(pathname==='/'){
        let html=body.toString('utf8').replace('__LOCAL_TOKEN__',token);
        if(deployment.deployed)html=html.replaceAll('내 PC 전용','접근 보호').replaceAll('파일은 외부 서버로 전송되지 않습니다.','파일은 계산 서버에서 처리됩니다.').replaceAll('127.0.0.1 · 로컬 실행','로그인한 작업 공간').replaceAll('로컬 워크스페이스','온라인 작업 공간').replaceAll('로컬 작업 공간','온라인 작업 공간').replace('class="nav hidden" id="logout"','class="nav" id="logout"');
        body=Buffer.from(html);res.setHeader('Set-Cookie',`energy-session=${token}; HttpOnly; SameSite=Strict; Path=/${deployment.deployed?'; Secure':''}`);
      }
      res.writeHead(200,{'Content-Type':pathname==='/'?'text/html; charset=utf-8':pathname.endsWith('.js')?'application/javascript; charset=utf-8':'text/css; charset=utf-8','Cache-Control':'no-store'});return res.end(body);
    }
    if(!pathname.startsWith('/api/'))throw error('페이지를 찾을 수 없습니다.',404);
    auth(req);
    if(await handleSeries(req,res,url))return;
    if(req.method==='GET'&&pathname==='/api/bootstrap'){const current=inputsStore.current();return json(res,200,{...current,assets:await Promise.all(current.assets.map(async a=>({...publicAsset(a),available:await exists(a.path)}))),year:2026,month:11,deployed:deployment.deployed,runtime:{python:await exists(python),engine:spreadsheetEngine,artifact:spreadsheetEngine==='portable'||await exists(path.join(workspace,'node_modules/@oai/artifact-tool'))}});}
    if(req.method==='GET'&&pathname==='/api/layout') {
      let period;try{period=validateInput({mode:url.searchParams.get('mode'),year:url.searchParams.get('year'),month:url.searchParams.get('month')});}catch(e){throw error(e.message);}
      const lease=await inputsStore.acquire(url.searchParams.get('master'),'master');
      try{const a=lease.asset;const stat=await fs.stat(a.path);
      const key=[a.id,stat.mtimeMs,stat.size,period.mode,period.year,period.month].join(':');
      if(!layoutCache.has(key)) {
        if(layoutCache.size>=64)layoutCache.delete(layoutCache.keys().next().value);
        const pending=locatePeriod(a.path,period.mode,period.year,period.month).catch(e=>{layoutCache.delete(key);throw e;});layoutCache.set(key,pending);
      }
      return json(res,200,await layoutCache.get(key));
      }finally{await lease.release();}
    }
    if(req.method==='POST'&&pathname==='/api/upload') {
      const kind=url.searchParams.get('kind');if(!allowed[kind])throw error('허용되지 않은 파일 종류입니다.');
      const raw=await readBody(req,64*1024*1024);
      const form=await new Response(raw,{headers:{'Content-Type':req.headers['content-type']??''}}).formData();
      const file=form.get('file');if(!file||typeof file.arrayBuffer!=='function')throw error('파일을 선택하세요.');
      const name=safeName(file.name);
      if(file.name.startsWith('~$'))throw error('엑셀 잠금 파일(~$)이 아닌 실제 파일을 선택하세요.');
      if(!allowed[kind].includes(path.extname(name).toLowerCase()))throw error(`허용 확장자: ${allowed[kind].join(', ')}`);
      if(file.size===0||file.size>32*1024*1024)throw error('빈 파일이거나 32MB 제한을 초과했습니다.');
      const bytes=Buffer.from(await file.arrayBuffer());let format;try{format=detectInputFormat(bytes,kind);}catch(e){throw error(e.message);}
      const a=await inputsStore.upload(kind,name,bytes,url.searchParams.get('replaces'));a.format=format;return json(res,201,publicAsset(a));
    }
    const temporary=pathname.match(/^\/api\/uploads\/([a-f0-9-]{36})$/);
    if(req.method==='DELETE'&&temporary){await inputsStore.discard(temporary[1]);return json(res,200,{removed:true});}
    if(req.method==='POST'&&pathname==='/api/settings') {
      const input=await readJson(req);
      const current=await inputsStore.updateTemplates(input);return json(res,200,{...current,assets:current.assets.map(publicAsset)});
    }
    if(req.method==='GET'&&pathname==='/api/jobs')return json(res,200,[...jobs.values()].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,30).map(j=>({...publicJob(j),report:undefined})));
    if(req.method==='POST'&&pathname==='/api/jobs') {
      let input;try{input=validateInput(await readJson(req));}catch(e){throw error(e.message);}
      if(!input.master)throw error('최신 통합시트를 매번 새로 업로드하세요.');
      const ids={master:input.master};
      if(input.mode!=='electricity'){ids.sfims=input.sfims??state.defaults.sfims;ids.gas=input.gas;}
      if(input.mode!=='gas'){ids.summary=input.summary??state.defaults.summary;ids.csv=input.csv;ids.boundary=input.boundary;}
      const leases=[];let consumed=false;
      try{
      for(const [role,id] of Object.entries(ids))leases.push([role,await inputsStore.acquire(id,role,{claim:role==='master'})]);
      const assets=leases.map(([role,lease])=>[role,lease.asset]);
      const baseRevision=state.revision,baseMasterId=input.master;
      const baseMasterHash=await hash(assets.find(([role])=>role==='master')[1].path);
      const id=randomUUID();const work=path.join(data,'jobs',id);await fs.mkdir(path.join(work,'inputs'),{recursive:true});
      const inputs={};
      for(const [role,a] of assets){const dir=path.join(work,'inputs',role);await fs.mkdir(dir);inputs[role]=path.join(dir,a.name);await fs.copyFile(a.path,inputs[role]);}
      if(await hash(inputs.master)!==baseMasterHash)throw error('복사 중 통합시트가 변경됐습니다. 다시 업로드하세요.',409);
      const prefix=`${input.year}년${String(input.month).padStart(2,'0')}월_${input.mode==='both'?'가스전기':input.mode==='gas'?'가스':'전기'}`;
      const outputMaster=path.join(work,`${prefix}_통합시트.xlsx`);await fs.copyFile(inputs.master,outputMaster);
      const writingDate=new Date(Date.UTC(input.year,input.month,1));
      const summaryOutput=input.mode!=='gas'?path.join(work,`전력사용량정리_작성(${String(writingDate.getUTCFullYear()).slice(-2)}년${String(writingDate.getUTCMonth()+1).padStart(2,'0')}월).xlsx`):null;
      const config={mode:input.mode,year:input.year,month:input.month,sourceMonth:input.sourceMonth,manual:input.manual,inputs,work,outputMaster,summaryOutput,calculation:path.join(work,'calculation.json'),configPath:path.join(work,'config.json')};
      await fs.writeFile(config.configPath,JSON.stringify(config,null,2));
      const job={id,config,status:'queued',step:'처리 대기',progress:0,log:'',baseRevision,baseMasterId,baseMasterHash,createdAt:new Date().toISOString()};jobs.set(id,job);await saveJob(job);consumed=true;enqueue(job,'plan');return json(res,202,publicJob(job));
      }finally{for(const [role,lease] of leases)await lease.release({consume:consumed&&role==='master'});}
    }
    const match=pathname.match(/^\/api\/jobs\/([a-zA-Z0-9-]+)(?:\/(apply|promote|download)(?:\/([a-z]+))?)?$/);
    if(match) {
      const job=jobs.get(match[1]);if(!job)throw error('작업을 찾을 수 없습니다.',404);
      if(req.method==='GET'&&!match[2])return json(res,200,publicJob(job));
      if(req.method==='POST'&&match[2]==='apply') {
        const input=await readJson(req);if(job.status!=='ready')throw error('계산 완료 후에만 결과를 만들 수 있습니다.',409);
        if(job.report.pending.length&&!input.ackPending)throw error('별도 수령값 확인 대기를 포함한 임시 결과임을 확인해주세요.');
        job.status='applying';job.progress=0;job.step='결과 생성 대기';await saveJob(job);enqueue(job,'apply');return json(res,202,publicJob(job));
      }
      if(req.method==='POST'&&match[2]==='promote') {
        throw error('통합시트는 다음 작업에서 새로 업로드하세요. 자동 기준 지정은 사용하지 않습니다.',410);
      }
      if(req.method==='GET'&&match[2]==='download') {
        const file=files(job).find(f=>f.key===match[3]);if(!file)throw error('아직 내려받을 수 없는 파일입니다.',404);
        if(['master','summary'].includes(file.key)){
          try{
            if(job.status==='done')await verifyFinalFiles(job);
            else if(job.readyHashes?.summary&&await hash(file.path)!==job.readyHashes.summary)throw new Error('검토 이후 정리 파일이 변경됐습니다. 다시 계산하세요.');
          }catch(e){throw error(e.message,409);}
        }
        const body=await fs.readFile(file.path);res.writeHead(200,{'Content-Type':file.name.endsWith('.csv')?'text/csv; charset=utf-8':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':`attachment; filename="energy-result.${file.name.endsWith('.csv')?'csv':'xlsx'}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,'Cache-Control':'no-store'});return res.end(body);
      }
    }
    throw error('요청을 찾을 수 없습니다.',404);
  }catch(e){if(!res.headersSent)json(res,e.status??500,{error:e.message??'처리 중 오류가 발생했습니다.',...(e.loginRequired?{loginRequired:true}:{})});else res.end();}
});
server.requestTimeout=deployment.deployed?120000:30000;
server.listen(port,deployment.bind,()=>console.log(deployment.deployed?`Server: ${deployment.bind}:${port}`:`Local: ${origin}`));
server.on('error',e=>{console.error(e.message);process.exitCode=1});
