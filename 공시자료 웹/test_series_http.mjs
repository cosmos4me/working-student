import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {appRoot,python} from './engine.mjs';
import {validateSeries,checkBemsNames} from './time_series_jobs.mjs';

test('series parameters and filename roles are checked before processing',()=>{
  const buildings=['43','56','75','902'],extraNames=buildings.flatMap(b=>['에너지원별','용도별'].map(s=>`202611_${b}_${s}.xls`));
  assert.doesNotThrow(()=>validateSeries({mode:'bems',year:2026,month:11,inputs:extraNames,settings:{buildings}}));
  assert.doesNotThrow(()=>checkBemsNames(extraNames,'202611',buildings));
  assert.throws(()=>validateSeries({mode:'bems',year:2026,month:11,inputs:extraNames.slice(0,7),settings:{buildings}}));
  for(const body of [{},{mode:'gas'},{mode:'ebvs',year:2026,month:0,inputs:['x']},{mode:'bems',year:2026,month:11,inputs:['x']}])assert.throws(()=>validateSeries(body));
  const names=['43','56','75'].flatMap(b=>['에너지원별','용도별'].map(s=>`202611_${b}_${s}.xls`));assert.doesNotThrow(()=>checkBemsNames(names,'202611'));assert.throws(()=>checkBemsNames(names,'202612'));assert.throws(()=>checkBemsNames(names.slice(0,5).concat(names[0]),'202611'));
  assert.throws(()=>validateSeries({mode:'ebvs',year:2026,month:11,inputs:['x'],settings:{nameMap:{'111':'../bad'}}}));
  assert.throws(()=>validateSeries({mode:'bems',year:2026,month:11,inputs:['1','2','3','4','5','6'],settings:{buildings:['43','43','75']}}));
  assert.doesNotThrow(()=>checkBemsNames(names.map(n=>n.replace('_75_','_902_')),'202611',['43','56','902']));
});

test('EBVS/BEMS upload, validation, ZIP downloads and disclosure isolation',{timeout:90000},async t=>{
  const root=path.join(appRoot,'.data','series-tests');await fs.mkdir(root,{recursive:true});const data=await fs.mkdtemp(path.join(root,'run-'));
  await fs.writeFile(path.join(data,'state.json'),JSON.stringify({assets:{},defaults:{},revision:0}));
  const port=8767,url=`http://127.0.0.1:${port}`,child=spawn(process.execPath,[path.join(appRoot,'server.mjs')],{windowsHide:true,env:{...process.env,ENERGY_APP_PORT:String(port),ENERGY_APP_DATA:data}});let log='';child.stdout.on('data',x=>log+=x);child.stderr.on('data',x=>log+=x);
  t.after(async()=>{if(child.exitCode===null){child.kill();await Promise.race([once(child,'exit'),new Promise(r=>setTimeout(r,2500))]);}const resolved=await fs.realpath(data),base=await fs.realpath(root);assert.equal(path.dirname(resolved).toLowerCase(),base.toLowerCase());await fs.rm(resolved,{recursive:true,force:true});});
  for(let i=0;i<150&&!log.includes('Local:');i++)await new Promise(r=>setTimeout(r,50));assert.ok(log.includes('Local:'),log);
  const html=await fetch(url+'/'),cookie=html.headers.get('set-cookie').split(';')[0],page=await html.text(),token=page.match(/name="local-token" content="([a-f0-9]+)"/)[1];assert.ok(page.includes('id="home-view"'));assert.ok(page.includes('id="ebvs-view"'));assert.ok(page.includes('id="bems-view"'));
  async function call(route,body){const r=await fetch(url+route,{method:body===undefined?'GET':'POST',headers:{cookie,'X-Local-Token':token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,value:await r.json()};}
  async function upload(kind,name,text){const form=new FormData();form.append('file',new Blob([text]),name);const r=await fetch(`${url}/api/upload?kind=${kind}`,{method:'POST',headers:{cookie,'X-Local-Token':token},body:form});assert.equal(r.status,201);return r.json();}
  function makeZip(entries){return execFileSync(python,['-c','import io,json,sys,zipfile; b=io.BytesIO(); z=zipfile.ZipFile(b,"w",zipfile.ZIP_DEFLATED); [(z.writestr(e["name"],e["text"])) for e in json.loads(sys.stdin.buffer.read().decode("utf-8"))]; z.close(); sys.stdout.buffer.write(b.getvalue())'],{input:JSON.stringify(entries),windowsHide:true});}
  async function finish(id){for(let i=0;i<150;i++){const {value:j}=await call('/api/series/jobs/'+id);if(['done','error'].includes(j.status))return j;await new Promise(r=>setTimeout(r,100));}throw Error('Series job timeout');}
  assert.equal((await fetch(url+'/api/series/jobs')).status,401);
  const originalDefaults=(await call('/api/bootstrap')).value.defaults;
  const raw=['AE_LOCATION\tAE_DATE\tAE_VALUE',...['111','112','113','114','411','412','413','414','611','612','811','812'].flatMap(code=>[`${code}\t2026-11-01 00:00:00\t1`,`${code}\t2026-11-01 00:30:00\t2`])].join('\n');
  const ebvs=await upload('ebvs','AMS_ELECTRIC_20261101_20261130.xls',raw);
  const started=await call('/api/series/jobs',{mode:'ebvs',year:2026,month:11,inputs:[ebvs.id],settings:{nameMap:{'111':'Custom power'},regionMap:{'1':'Custom campus'},excludedCodes:['114']}});assert.equal(started.status,202);
  assert.equal((await call('/api/series/jobs',{mode:'ebvs',year:2026,month:11,inputs:[ebvs.id]})).status,400);
  const done=await finish(started.value.id);assert.equal(done.status,'done',done.error);assert.equal(done.report.fileCount,16);assert.equal(done.report.individualTotal,36);assert.equal(done.report.regionTotal,33);
  assert.ok(done.report.files.some(f=>f.path==='202611_Custom power.csv'));assert.ok(done.report.files.some(f=>f.path==='202611_Custom campus.csv'));assert.equal(done.report.settings.nameMap['111'],'Custom power');
  const download=await fetch(url+done.files[0].url,{headers:{cookie}}),bytes=Buffer.from(await download.arrayBuffer());assert.equal(download.status,200);assert.equal(bytes.subarray(0,2).toString(),'PK');
  const names=JSON.parse(execFileSync(python,['-c','import io,sys,json,zipfile; z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())); print(json.dumps(z.namelist()))'],{input:bytes,encoding:'utf8',windowsHide:true}));assert.deepEqual(names.sort(),done.report.files.map(f=>f.path).sort());
  const inputs=[],sourceEntries=[];
  for(const building of ['43','56','75'])for(const [suffix,columns] of [['에너지원별',['전기','태양광']],['용도별',['급탕','냉방','난방']]]){
    const text=[['시간',...columns].join('\t'),['2026-11-01 0',...columns.map(()=>1)].join('\t'),['2026-11-01 24',...columns.map(()=>2)].join('\t')].join('\n'),name=`202611_${building}_${suffix}.xls`;inputs.push((await upload('bems',name,text)).id);sourceEntries.push({name:'자료/'+name,text});
  }
  assert.equal((await call('/api/series/jobs',{mode:'bems',year:2026,month:12,inputs})).status,400);
  assert.equal((await call('/api/series/jobs',{mode:'bems',year:2026,month:11,inputs:inputs.slice(0,5)})).status,400);
  const b=await call('/api/series/jobs',{mode:'bems',year:2026,month:11,inputs});assert.equal(b.status,202);const complete=await finish(b.value.id);assert.equal(complete.status,'done',complete.error);assert.equal(complete.report.fileCount,15);assert.ok(complete.report.files.some(f=>f.path==='43동/전기/11월.csv'));
  assert.equal((await fetch(url+complete.files[0].url,{headers:{cookie}})).status,200);
  const archive=await upload('bemsZip','자료.zip',makeZip(sourceEntries)),unpacked=await call('/api/series/unpack',{input:archive.id});assert.equal(unpacked.status,201);assert.equal(unpacked.value.period,'202611');assert.equal(unpacked.value.files.length,6);
  assert.equal((await call('/api/series/unpack',{input:archive.id})).status,400);
  const zippedStart=await call('/api/series/jobs',{mode:'bems',year:2026,month:11,inputs:unpacked.value.files.map(f=>f.id)});assert.equal(zippedStart.status,202);const zippedDone=await finish(zippedStart.value.id);assert.equal(zippedDone.status,'done',zippedDone.error);assert.deepEqual(zippedDone.report.files,complete.report.files);
  const mixed=sourceEntries.map((e,i)=>i===5?{...e,name:e.name.replace('202611','202612')}:e),mixedZip=await upload('bemsZip','mixed.zip',makeZip(mixed));const rejected=await call('/api/series/unpack',{input:mixedZip.id});assert.equal(rejected.status,400);assert.match(rejected.value.error,/연월/);
  assert.equal((await fs.readdir(path.join(data,'time-series-unpack'))).length,0);
  const bad=await upload('ebvs','bad.csv','wrong,columns\n1,2'),failed=await call('/api/series/jobs',{mode:'ebvs',year:2026,month:11,inputs:[bad.id]});assert.equal(failed.status,202);const error=await finish(failed.value.id);assert.equal(error.status,'error');assert.equal(error.files.length,0);assert.equal((await call(`/api/series/jobs/${error.id}/download`)).status,409);
  assert.deepEqual((await call('/api/bootstrap')).value.defaults,originalDefaults);assert.deepEqual((await call('/api/jobs')).value,[]);assert.equal((await call('/api/series/jobs?mode=bems')).value.length,2);
});
