// Isolated HTTP workflows. Production settings/files are copied, never changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {appRoot,hash} from './engine.mjs';

test('user workflows against an isolated local server',{timeout:180000},async t=>{
  const production=path.join(appRoot,'.data');const qaRoot=path.join(production,'flow-tests');await fs.mkdir(qaRoot,{recursive:true});
  const qa=await fs.mkdtemp(path.join(qaRoot,'run-'));await fs.mkdir(path.join(qa,'jobs'));await fs.mkdir(path.join(qa,'uploads'));
  let child;
  t.after(async()=>{
    if(child&&child.exitCode===null){child.kill();await Promise.race([once(child,'exit'),new Promise(r=>setTimeout(r,3000))]);}
    const resolved=await fs.realpath(qa),base=await fs.realpath(qaRoot);assert.equal(path.dirname(resolved).toLowerCase(),base.toLowerCase());
    await fs.rm(resolved,{recursive:true,force:true});
  });
  const state=JSON.parse(await fs.readFile(path.join(production,'state.json'),'utf8'));const assets={};
  for(const [kind,id] of Object.entries(state.defaults)){
    const old=state.assets[id];if(!old)continue;const file=path.join(qa,`${kind}-a${path.extname(old.path)}`);await fs.copyFile(old.path,file);
    assets[`${kind}-a`]={...old,id:`${kind}-a`,path:file,name:path.basename(file)};
  }
  const masterA=assets['master-a'].path,masterB=path.join(qa,'master-b.xlsx');await fs.copyFile(masterA,masterB);
  assets['master-b']={...assets['master-a'],id:'master-b',path:masterB,name:'master-b.xlsx'};
  const defaults={master:'master-a',sfims:'sfims-a',summary:'summary-a'};
  await fs.writeFile(path.join(qa,'state.json'),JSON.stringify({assets,defaults,revision:0}));
  const finished=[];
  for(const name of await fs.readdir(path.join(production,'jobs'))){
    try{const j=JSON.parse(await fs.readFile(path.join(production,'jobs',name,'job.json'),'utf8'));if(j.status==='done'&&j.config.mode==='gas')finished.push(j);}catch{}
  }
  finished.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));assert.ok(finished[0],'Run the ordinary gas integration test once first');
  const masterBytes=await fs.readFile(masterA);const resultBytes=await fs.readFile(finished[0].config.outputMaster);
  for(const id of ['flow-good','flow-stale','flow-tampered','flow-base-edited','flow-missing','flow-interrupted']){
    const dir=path.join(qa,'jobs',id);await fs.mkdir(dir);const output=path.join(dir,'result.xlsx');await fs.writeFile(output,resultBytes);
    const config={...finished[0].config,work:dir,outputMaster:output,summaryOutput:null,configPath:path.join(dir,'config.json')};
    const j={...finished[0],id,config,promoted:false,baseRevision:0,baseMasterId:'master-a',baseMasterHash:await hash(masterA),finalHashes:{master:await hash(output)}};
    if(id==='flow-interrupted')j.status='running';
    await fs.writeFile(config.configPath,JSON.stringify(config));await fs.writeFile(path.join(dir,'job.json'),JSON.stringify(j));
  }
  const port=Number(process.env.ENERGY_FLOW_PORT??8766),url=`http://127.0.0.1:${port}`;
  child=spawn(process.execPath,[path.join(appRoot,'server.mjs')],{cwd:appRoot,windowsHide:true,env:{...process.env,ENERGY_APP_PORT:String(port),ENERGY_APP_DATA:qa}});
  let log='';child.stdout.on('data',x=>log+=x);child.stderr.on('data',x=>log+=x);
  let cookie,token;const created=[];
  async function call(route,body){const headers={cookie,'X-Local-Token':token};if(body!==undefined)headers['Content-Type']='application/json';const r=await fetch(url+route,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,value:await r.json()};}
  async function upload(name,bytes,kind='gas'){
    const form=new FormData();form.append('file',new Blob([bytes]),name);const r=await fetch(`${url}/api/upload?kind=${kind}`,{method:'POST',headers:{cookie,'X-Local-Token':token},body:form});return {status:r.status,value:await r.json()};
  }
  async function waitError(id){for(let n=0;n<200;n++){const {value:j}=await call('/api/jobs/'+id);if(j.status==='error')return j;await new Promise(r=>setTimeout(r,150));}throw Error('Expected invalid-file job to stop');}
  {
    let ready=false;for(let n=0;n<150;n++){if(log.includes(`Local: ${url}`)){try{const r=await fetch(url+'/api/health');if(r.ok){ready=true;break;}}catch{}}if(child.exitCode!==null)break;await new Promise(r=>setTimeout(r,100));}
    assert.ok(ready,log);const page=await fetch(url+'/');cookie=page.headers.get('set-cookie').split(';')[0];token=(await page.text()).match(/name="local-token" content="([a-f0-9]+)"/)[1];
    await t.test('saving unchanged settings does not make existing results stale',async()=>{
      const a=(await call('/api/bootstrap')).value;const b=await call('/api/settings',a.defaults);assert.equal(b.status,200);assert.equal(b.value.revision,a.revision);
    });
    await t.test('a partially invalid settings change applies nothing',async()=>{
      const a=(await call('/api/bootstrap')).value;const rejected=await call('/api/settings',{master:'master-b',sfims:'missing-file'});assert.equal(rejected.status,400);
      const b=(await call('/api/bootstrap')).value;assert.deepEqual(b.defaults,a.defaults);assert.equal(b.revision,a.revision);
    });
    await t.test('null and array request bodies are rejected without server errors',async()=>{
      for(const route of ['/api/settings','/api/jobs'])for(const body of [null,[]])assert.equal((await call(route,body)).status,400);
    });
    await t.test('a completed job cannot be applied again',async()=>{assert.equal((await call('/api/jobs/flow-good/apply',{ackPending:true})).status,409);});
    await t.test('restarted unfinished work is explicit and never downloadable',async()=>{
      const r=await call('/api/jobs/flow-interrupted');assert.equal(r.value.status,'error');assert.match(r.value.step,/재시작/);assert.equal(r.value.files.length,0);
      assert.equal((await call('/api/jobs/flow-interrupted/download/master')).status,404);
      const saved=JSON.parse(await fs.readFile(path.join(qa,'jobs/flow-interrupted/job.json'),'utf8'));assert.equal(saved.status,'error');
    });
    await t.test('automatic promotion is disabled for historical results',async()=>{
      assert.equal((await call('/api/jobs/flow-good/promote',{})).status,410);assert.equal((await call('/api/bootstrap')).value.revision,0);
    });
    await t.test('changed result files cannot be downloaded or promoted',async()=>{
      const file=path.join(qa,'jobs/flow-tampered/result.xlsx');await fs.appendFile(file,'test-only-change');
      assert.equal((await call('/api/jobs/flow-tampered/download/master')).status,409);
      assert.equal((await call('/api/jobs/flow-tampered/promote',{ackPending:true})).status,410);
      assert.equal((await call('/api/bootstrap')).value.revision,0);
    });
    await t.test('a missing result asks for recalculation instead of opening a broken download',async()=>{
      await fs.unlink(path.join(qa,'jobs/flow-missing/result.xlsx'));
      const r=await call('/api/jobs/flow-missing/download/master');assert.equal(r.status,409);assert.match(r.value.error,/다시 계산/);
    });
    await t.test('bootstrap lists only two current templates and never an automatic master',async()=>{
      const b=(await call('/api/bootstrap')).value;assert.equal(b.defaults.master,undefined);assert.equal(b.assets.length,2);assert.deepEqual(b.assets.map(a=>a.kind).sort(),['sfims','summary']);
      assert.equal((await call('/api/layout?mode=gas&year=2026&month=11')).status,400);
      for(const master of [undefined,'master-a','master-b'])assert.equal((await call('/api/jobs',{mode:'gas',year:2026,month:11,master})).status,400);
    });
    await t.test('uploads are temporary and deleting one removes its own copy only',async()=>{
      const before=JSON.parse(await fs.readFile(path.join(qa,'state.json'),'utf8'));
      const a=await upload('new-master.xlsx',masterBytes,'master');assert.equal(a.status,201);
      assert.deepEqual(JSON.parse(await fs.readFile(path.join(qa,'state.json'),'utf8')).assets,before.assets);
      const r=await call(`/api/layout?master=${a.value.id}&mode=gas&year=2026&month=11`);assert.equal(r.value.targetColumn,'DL');
      assert.equal((await fetch(`${url}/api/uploads/${a.value.id}`,{method:'DELETE',headers:{cookie,'X-Local-Token':token}})).status,200);
      assert.equal((await call(`/api/layout?master=${a.value.id}&mode=gas&year=2026&month=11`)).status,400);assert.equal(await hash(masterA),await hash(masterB));
    });
    await t.test('template replacement deduplicates and exposes no upload history',async()=>{
      const bytes=await fs.readFile(assets['sfims-a'].path);
      for(let i=0;i<3;i++){const a=await upload('replacement.xlsx',bytes,'sfims');assert.equal(a.status,201);assert.equal((await call('/api/settings',{sfims:a.value.id})).status,200);}
      const b=(await call('/api/bootstrap')).value;assert.equal(b.assets.length,2);assert.equal(b.assets.find(a=>a.kind==='sfims').name,'replacement.xlsx');assert.equal((await fs.readdir(path.join(qa,'current-templates/sfims'))).length,1);
    });
    await t.test('empty, locked and wrong-extension files stop at upload',async()=>{
      for(const [name,bytes] of [['empty.xlsx',''],['~$locked.xlsx','lock'],['wrong.txt','data']])assert.equal((await upload(name,bytes)).status,400);
    });
    const invalid=await upload('damaged.xlsx','not-an-excel-archive');assert.equal(invalid.status,201);
    await t.test('damaged Excel data never yields a downloadable result',async()=>{
      const master=await upload('master.xlsx',masterBytes,'master');const r=await call('/api/jobs',{master:master.value.id,mode:'gas',year:2026,month:11,gas:invalid.value.id});assert.equal(r.status,202);created.push(r.value.id);
      const failed=await waitError(r.value.id);assert.equal(failed.files.length,0);
      assert.equal((await call(`/api/jobs/${r.value.id}/download/master`)).status,404);
      assert.equal((await call(`/api/jobs/${r.value.id}/promote`,{ackPending:true})).status,410);
    });
    await t.test('a master upload creates only one job even under concurrent requests',async()=>{
      const master=await upload('master.xlsx',masterBytes,'master'),body={master:master.value.id,mode:'gas',year:2026,month:11,gas:invalid.value.id};
      const results=await Promise.all([call('/api/jobs',body),call('/api/jobs',body)]);assert.equal(results.filter(r=>r.status===202).length,1);created.push(results.find(r=>r.status===202).value.id);
      assert.equal((await call('/api/jobs',body)).status,400);
      const snapshot=JSON.parse(await fs.readFile(path.join(qa,'jobs',created.at(-1),'job.json'),'utf8'));assert.equal(await hash(snapshot.config.inputs.master),await hash(masterA));
      for(const id of created)await waitError(id);
    });
  }
});
