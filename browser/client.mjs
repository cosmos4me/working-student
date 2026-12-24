const MAX=32*1024*1024;
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const id=()=>crypto.randomUUID();
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
const name=value=>String(value).replaceAll('\\','/').split('/').at(-1).replace(/[\x00-\x1f<>:"/\\|?*]/g,'_').slice(0,180);
const roles=['master','gas','csv','boundary','sfims','summary','ebvs','bems','bemsZip'];
const assetInfo=a=>({id:a.id,kind:a.kind,name:a.name,size:a.size,format:a.format,available:true});

export class BrowserClient{
  constructor(store,rpc,{notice=()=>{},settings=globalThis.SeriesSettings}={}){this.store=store;this.rpc=rpc;this.notice=notice;this.settings=settings;this.pending=new Map();this.templates=new Map();this.jobs=new Map();this.buffers=new Map();}
  async init(){for(const a of await this.store.all('templates'))this.templates.set(a.kind,a);for(const j of await this.store.all('jobs'))this.jobs.set(j.id,j);return this;}
  defaults(){return Object.fromEntries([...this.templates].map(([kind,a])=>[kind,a.id]));}
  asset(key,kind){const a=this.pending.get(key)??this.templates.get(kind);if(!a||a.id!==key||a.kind!==kind||a.claimed)throw fail('파일을 다시 선택하세요.');return a;}
  async stage(a){if(!a.staged){a.path='/data/uploads/'+a.id+'/'+a.name;await this.rpc.call('write',{path:a.path,bytes:await a.blob.arrayBuffer()});a.staged=true;}return a.path;}
  async discard(key){const a=this.pending.get(key);if(a&&!a.claimed){this.pending.delete(key);this.rpc.call('remove',{path:a.directory??'/data/uploads/'+key}).catch(()=>{});}}
  async upload(kind,file,replaces){
    if(!roles.includes(kind)||!file||!file.size||file.size>MAX)throw fail('파일은 0바이트 초과, 32MB 이하여야 합니다.');
    const fileName=name(file.name);const extension=fileName.split('.').at(-1).toLowerCase();
    const allowed=kind==='bemsZip'?['zip']:['master','sfims','summary'].includes(kind)?['xlsx']:['xls','xlsx','csv','tsv'];
    if(!allowed.includes(extension)||fileName.startsWith('~$'))throw fail('파일 형식을 확인하세요.');
    const head=new Uint8Array(await file.slice(0,8192).arrayBuffer());const zip=head[0]===80&&head[1]===75;
    const xls=[208,207,17,224,161,177,26,225].every((b,i)=>head[i]===b);const utf16=(head[0]===255&&head[1]===254)||(head[0]===254&&head[1]===255);
    const format=kind==='bemsZip'?'zip':zip?'xlsx':xls?'xls':'text';
    if(kind==='bemsZip'&&!zip||['master','sfims','summary'].includes(kind)&&!zip||format==='text'&&!utf16&&head.includes(0))throw fail('파일 내용을 읽을 수 없습니다.');
    const a={id:id(),kind,name:fileName,size:file.size,format,blob:file};await this.stage(a);this.pending.set(a.id,a);if(replaces)await this.discard(replaces);return assetInfo(a);
  }
  async collect(job,files,series=false){
    job.files=[];
    for(const file of files){const key=file.key??'zip',bytes=(await this.rpc.call('read',{path:file.path})).bytes;const blob=new Blob([bytes],{type:file.name.endsWith('.zip')?'application/zip':file.name.endsWith('.csv')?'text/csv':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});this.buffers.set(job.id+'/'+key,blob);job.files.push({key,name:file.name,label:file.name,url:series?`/api/series/jobs/${job.id}/download`:`/api/jobs/${job.id}/download/${key}`});}
  }
  public(job){return {id:job.id,mode:job.mode,year:job.year,month:job.month,inputMasterName:job.inputMasterName,status:job.status,step:job.step,progress:job.progress,error:job.error??null,log:'',createdAt:job.createdAt,report:job.report??null,verification:job.verification??null,files:job.files??[]};}
  async persist(job){
    const record=this.public(job),operations=[{store:'jobs',key:job.id,value:record}];for(const f of record.files)operations.push({store:'files',key:job.id+'/'+f.key,value:this.buffers.get(job.id+'/'+f.key)});
    try{await this.store.write(operations);}catch{this.notice('기록을 저장하지 못했습니다. 결과 파일을 내려받으세요.');}
  }
  update(job,step,progress){job.step=step;job.progress=progress;}
  async start(body,series){
    const {mode}=body,year=Number(body.year),month=Number(body.month);
    if(!Number.isInteger(year)||year<2015||year>2100||!Number.isInteger(month)||month<(series?1:2)||month>12)throw fail('사용 연월을 확인하세요.');
    if(!((series?['ebvs','bems']:['gas','electricity','both']).includes(mode)))throw fail('작업 종류를 확인하세요.');
    let selected=[],settings,inputs={};
    if(series){
      settings=this.settings.normalize(mode,body.settings);
      const count=mode==='ebvs'?1:settings.buildings.length*2;if(!Array.isArray(body.inputs)||body.inputs.length!==count||new Set(body.inputs).size!==count)throw fail(`파일 ${count}개를 선택하세요.`);
      selected=body.inputs.map(key=>this.asset(key,mode));
      if(mode==='bems'){
        const period=year+String(month).padStart(2,'0'),expected=settings.buildings.flatMap(b=>['에너지원별','용도별'].map(s=>period+'_'+b+'_'+s));const actual=selected.map(a=>a.name.normalize('NFC').replace(/\.(xls|xlsx|csv|tsv)$/i,''));
        if(new Set(actual).size!==count||expected.some(n=>!actual.includes(n)))throw fail('파일명·연월·대상 동번호를 확인하세요.');
      }
    }else{
      const ids={master:body.master};if(mode!=='electricity'){ids.gas=body.gas;ids.sfims=body.sfims??this.defaults().sfims;}if(mode!=='gas'){ids.csv=body.csv;ids.boundary=body.boundary;ids.summary=body.summary??this.defaults().summary;}
      selected=Object.entries(ids).map(([kind,key])=>this.asset(key,kind));
    }
    const claimed=selected.filter(a=>series||a.kind==='master');for(const a of claimed)a.claimed=true;
    const job={id:id(),mode,year,month,createdAt:new Date().toISOString(),status:'queued',step:'대기 중',progress:0,files:[],inputMasterName:selected.find(a=>a.kind==='master')?.name};this.jobs.set(job.id,job);
    this.calculate(job,body,selected,claimed,settings,series).catch(error=>{job.status='error';job.error=String(error.message??error);job.step='입력 확인 필요';});return this.public(job);
  }
  async calculate(job,body,selected,claimed,settings,series){
    job.status='running';const work='/data/jobs/'+job.id;job.work=work;
    try{
      for(const a of selected)await this.stage(a);
      let config;
      if(series)config={mode:job.mode,year:job.year,month:job.month,settings,work,inputs:selected.map(a=>({name:a.name,path:a.path}))};
      else{
        let manual=body.manual??(job.mode==='both'?{gas:{},electricity:{}}:{});
        function readings(values){if(!values||typeof values!=='object'||Array.isArray(values))throw fail('별도 수령값을 확인하세요.');const output={};for(const [code,value] of Object.entries(values)){if(!['43_2','56_1','303'].includes(code))throw fail('별도 수령 동번호를 확인하세요.');if(String(value).trim()==='')continue;if(!/^\d{1,12}(?:\.\d{1,9})?$/.test(String(value)))throw fail('별도값은 0 이상의 숫자여야 합니다.');output[code]=String(value);}return output;}
        manual=job.mode==='both'?{gas:readings(manual.gas??{}),electricity:readings(manual.electricity??{})}:readings(manual);
        const writing=new Date(Date.UTC(job.year,job.month,1));const sourceMonth=Number(body.sourceMonth??job.month);if(!Number.isInteger(sourceMonth)||sourceMonth<2||sourceMonth>12)throw fail('가스 원본 월을 확인하세요.');
        config={id:job.id,mode:job.mode,year:job.year,month:job.month,sourceMonth,manual,work,inputs:Object.fromEntries(selected.map(a=>[a.kind,a.path])),outputMaster:work+'/통합시트.xlsx',summaryOutput:job.mode==='gas'?null:work+`/전력사용량정리_작성(${writing.getUTCFullYear()}년${String(writing.getUTCMonth()+1).padStart(2,'0')}월).xlsx`,calculation:work+'/calculation.json',configPath:work+'/config.json'};
      }
      const result=await this.rpc.call(series?'series':'plan',config,(step,pct)=>this.update(job,step,pct));job.report=series?result:result.report;await this.collect(job,series?[{name:result.zipName,path:result.output}]:result.files,series);job.status=series?'done':'ready';job.step=series?'완료':'검토 후 결과를 만드세요.';job.progress=100;
      if(series){await this.persist(job);this.rpc.call('remove',{path:work}).catch(()=>{});}
    }finally{for(const a of claimed){a.claimed=false;await this.discard(a.id);}}
  }
  async fetch(input,options={}){
    try{
      const url=new URL(input,'https://working-student.invalid'),route=url.pathname,method=options.method??'GET';const body=typeof options.body==='string'?JSON.parse(options.body):options.body;
      if(route==='/api/bootstrap'){
        const previous=new Date();previous.setDate(1);previous.setMonth(previous.getMonth()-1);
        return json({defaults:this.defaults(),assets:[...this.templates.values()].map(assetInfo),year:previous.getFullYear(),month:Math.max(2,previous.getMonth()+1),runtime:{python:true,artifact:true,engine:'browser'},revision:0});
      }
      if(route==='/api/upload'&&method==='POST')return json(await this.upload(url.searchParams.get('kind'),body.get('file'),url.searchParams.get('replaces')),201);
      const remove=route.match(/^\/api\/uploads\/([\w-]+)$/);if(remove&&method==='DELETE'){await this.discard(remove[1]);return json({removed:true});}
      if(route==='/api/settings'&&method==='POST'){
        if(!body||Object.keys(body).some(k=>!['sfims','summary'].includes(k)))throw fail('계산 양식을 확인하세요.');const selected=Object.entries(body).map(([kind,key])=>this.asset(key,kind));
        await this.store.write(selected.map(a=>({store:'templates',key:a.kind,value:{...a,staged:false,claimed:false}})));for(const a of selected){this.templates.set(a.kind,a);this.pending.delete(a.id);}return json({defaults:this.defaults(),assets:[...this.templates.values()].map(assetInfo),revision:0});
      }
      if(route==='/api/layout'){
        const a=this.asset(url.searchParams.get('master'),'master');return json(await this.rpc.call('layout',{path:await this.stage(a),year:Number(url.searchParams.get('year')),month:Number(url.searchParams.get('month')),mode:url.searchParams.get('mode')}));
      }
      if(route==='/api/series/unpack'&&method==='POST'){
        const a=this.asset(body.input,'bemsZip');a.claimed=true;
        try{const directory='/data/unpack/'+id(),result=await this.rpc.call('unpack',{path:a.path,output:directory});const assets=[];for(const f of result.files){const blob=new Blob([(await this.rpc.call('read',{path:f.path})).bytes]);const item={id:id(),kind:'bems',name:f.name,size:blob.size,format:'text',blob,staged:true,path:f.path,directory};this.pending.set(item.id,item);assets.push(assetInfo(item));}return json({...result,files:assets},201);}finally{a.claimed=false;await this.discard(a.id);}
      }
      const series=route.startsWith('/api/series/');
      if(route==='/api/jobs'||route==='/api/series/jobs'){
        if(method==='POST')return json(await this.start(body,series),202);
        return json([...this.jobs.values()].filter(j=>(['ebvs','bems'].includes(j.mode))===series&&(!url.searchParams.get('mode')||j.mode===url.searchParams.get('mode'))).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).map(j=>this.public(j)));
      }
      const match=route.match(/^\/api\/(?:series\/)?jobs\/([\w-]+)(?:\/(apply|download|promote)(?:\/([a-z]+))?)?$/);
      if(match){
        const job=this.jobs.get(match[1]);if(!job)throw fail('작업을 찾을 수 없습니다.',404);
        if(!match[2])return json(this.public(job));
        if(match[2]==='promote')throw fail('다음 작업에 최신 통합시트를 새로 선택하세요.',410);
        if(match[2]==='apply'&&method==='POST'){
          if(job.status!=='ready')throw fail('계산 결과를 먼저 확인하세요.',409);if(job.report.pending.length&&!body.ackPending)throw fail('별도 수령 미확정 상태를 확인하세요.');job.status='applying';
          this.rpc.call('apply',{id:job.id},(s,p)=>this.update(job,s,p)).then(async result=>{job.verification=result.verification;await this.collect(job,result.files);job.status='done';job.step='완료';job.progress=100;await this.persist(job);this.rpc.call('remove',{path:job.work}).catch(()=>{});}).catch(error=>{job.status='error';job.error=error.message;});return json(this.public(job),202);
        }
        if(match[2]==='download'){
          const key=match[3]??'zip',file=job.files.find(f=>f.key===key);if(!file||!['ready','done'].includes(job.status))throw fail('결과를 먼저 생성하세요.',409);const blob=this.buffers.get(job.id+'/'+key)??await this.store.get('files',job.id+'/'+key);if(!blob)throw fail('저장된 파일이 없습니다.',404);return new Response(blob,{headers:{'Content-Type':blob.type,'Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`}});
        }
      }
      throw fail('요청을 찾을 수 없습니다.',404);
    }catch(error){return json({error:String(error.message??error)},error.status??400);}
  }
}
