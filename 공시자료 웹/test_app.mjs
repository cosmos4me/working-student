import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import { validateInput, workspace, hash, python, appRoot } from './engine.mjs';

async function sourceFixture(kind,name){
  const original=path.join(workspace,kind==='gas'?'가스':'전기',name);
  if(await fs.access(original).then(()=>true,()=>false))return original;
  const state=JSON.parse(await fs.readFile(path.join(workspace,'공시자료 웹/.data/state.json'),'utf8'));
  const versions=new Map();
  for(const a of Object.values(state.assets))if(a.kind===kind&&a.name===name&&await fs.access(a.path).then(()=>true,()=>false))versions.set(await hash(a.path),a.path);
  assert.equal(versions.size,1,`${name}: provide the original or one unambiguous uploaded fixture`);
  return [...versions.values()][0];
}

test('blank manual values and numeric zero are different',()=>{
  const v=validateInput({mode:'gas',year:2026,month:11,manual:{'43_2':'','56_1':'0','303':'12.5'}});
  assert.deepEqual(v.manual,{'56_1':'0','303':'12.5'});
});
test('selected year is retained; invalid years, January and invalid values stop',()=>{
  const base={mode:'gas',year:2026,month:11};
  assert.equal(validateInput({...base,year:2027}).year,2027);
  for(const change of [{year:1999},{year:2101},{year:2026.5},{month:1},{month:13},{manual:[]},{manual:null},{manual:'0'},{manual:{x:'1'}},{manual:{'303':'-1'}},{sourceMonth:0}])assert.throws(()=>validateInput({...base,...change}));
});
test('combined requests isolate manual readings for each energy',()=>{
  const base={mode:'both',year:2026,month:11};
  assert.deepEqual(validateInput({...base,manual:{gas:{'303':'0'},electricity:{'303':'123'}}}).manual,{gas:{'303':'0'},electricity:{'303':'123'}});
  assert.deepEqual(validateInput(base).manual,{gas:{},electricity:{}});
  for(const manual of [{'303':'1'},{other:{}},{gas:[]},{electricity:{'303':'-1'}}])assert.throws(()=>validateInput({...base,manual}));
});

if(process.env.ENERGY_TEST_URL) {
  const url=process.env.ENERGY_TEST_URL;
  let cookie,token,boot,gasReport,electricityReport;
  async function call(route,body,extra={}) {
    const headers={cookie,'X-Local-Token':token,...extra};
    if(body!==undefined)headers['Content-Type']='application/json';
    const r=await fetch(url+route,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body)});
    return {status:r.status,value:await r.json()};
  }
  async function upload(kind,file) {
    const form=new FormData();form.append('file',new Blob([await fs.readFile(file)]),path.basename(file));
    const r=await fetch(url+'/api/upload?kind='+kind,{method:'POST',headers:{cookie,'X-Local-Token':token},body:form});
    assert.equal(r.status,201);return r.json();
  }
  async function uploadMaster(){const state=JSON.parse(await fs.readFile(path.join(workspace,'공시자료 웹/.data/state.json'),'utf8'));return upload('master',state.assets[state.defaults.master].path);}
  async function waitJob(id,target) {
    for(let n=0;n<240;n++) {
      const {value:j}=await call('/api/jobs/'+id);
      if(j.status==='error')throw new Error(j.error);
      if(j.status===target)return j;
      await new Promise(r=>setTimeout(r,500));
    }
    throw new Error('Job timed out');
  }
  test('local HTTP security and upload validation',async()=>{
    const unauthorized=await fetch(url+'/api/bootstrap');assert.equal(unauthorized.status,401);
    const html=await fetch(url+'/');cookie=html.headers.get('set-cookie').split(';')[0];
    const text=await html.text();token=text.match(/name="local-token" content="([a-f0-9]+)"/)[1];
    assert.ok(html.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
    assert.equal((await call('/api/settings',{}, {'X-Local-Token':''})).status,403);
    assert.equal((await call('/api/settings',{}, {Origin:'https://untrusted.example'})).status,403);
    boot=(await call('/api/bootstrap')).value;
    assert.ok(!boot.defaults.master&&boot.defaults.sfims&&boot.defaults.summary);assert.equal(boot.assets.length,2);
    const master=await uploadMaster();
    for(const mode of ['gas','electricity']) {
      const here=(await call(`/api/layout?master=${master.id}&mode=${mode}&year=2026&month=11`)).value;
      assert.equal(here.valid,true);assert.equal(here.targetColumn,'DL');assert.equal(here.previousColumn,'DK');assert.equal(here.previousYearColumn,'CV');
      const old=(await call(`/api/layout?master=${master.id}&mode=${mode}&year=2025&month=11`)).value;
      assert.equal(old.valid,true);assert.equal(old.targetColumn,'CV');assert.equal(old.buildingColumn,'CJ');
      const future=(await call(`/api/layout?master=${master.id}&mode=${mode}&year=2027&month=4`)).value;
      assert.equal(future.valid,true);assert.equal(future.projected,true);assert.equal(future.targetColumn,'DU');assert.equal(future.previousYearColumn,'DE');
    }
    assert.equal((await call('/api/jobs',{mode:'gas',year:1999,month:11})).status,400);
    assert.equal((await call('/api/jobs',{mode:'gas',year:2026,month:11,gas:'not-an-asset'})).status,400);
    const form=new FormData();form.append('file',new Blob(['bad']),'wrong.txt');
    const bad=await fetch(url+'/api/upload?kind=gas',{method:'POST',headers:{cookie,'X-Local-Token':token},body:form});assert.equal(bad.status,400);
  });
  test('gas November: upload -> SFIMS review -> copied result; originals intact',{timeout:180000},async()=>{
    const raw=await sourceFixture('gas','도시가스_26년11월.xlsx');const source=await hash(raw);
    const state=JSON.parse(await fs.readFile(path.join(workspace,'공시자료 웹/.data/state.json'),'utf8'));const original=state.assets[state.defaults.master].path;
    const originalHash=await hash(original);
    const master=await uploadMaster();const a=await upload('gas',raw);const created=await call('/api/jobs',{master:master.id,mode:'gas',year:2026,month:11,sourceMonth:11,gas:a.id,manual:{}});assert.equal(created.status,202);
    const ready=await waitJob(created.value.id,'ready');
    gasReport=ready.report;
    assert.equal(ready.report.targetColumn,'DL');assert.equal(ready.report.totals.total,781285.628);assert.equal(ready.report.pending.length,3);assert.equal(ready.report.missing.length,0);
    assert.equal((await call(`/api/jobs/${ready.id}/apply`,{})).status,400);
    assert.equal((await call(`/api/jobs/${ready.id}/apply`,{ackPending:true})).status,202);
    const done=await waitJob(ready.id,'done');assert.equal(done.verification.otherMonthsPreserved,true);assert.equal(done.verification.otherSheetsPreserved,true);
    const file=await fetch(url+done.files.find(f=>f.key==='master').url,{headers:{cookie}});assert.equal(file.status,200);assert.equal(Buffer.from(await file.arrayBuffer()).subarray(0,2).toString(),'PK');
    assert.equal(await hash(raw),source);assert.equal(await hash(original),originalHash);
    console.log('Gas actual-data run:',done.id);
  });
  test('electricity November: summary + campus + copied master; originals intact',{timeout:240000},async()=>{
    const raw=await sourceFixture('csv','20261221_174740_전체.csv');
    const boundary=await sourceFixture('boundary','(종합)★목표관리 경계 내 전기사용 현황(`26.11.).xls');
    const before=[await hash(raw),await hash(boundary)];
    const csv=await upload('csv',raw);const xls=await upload('boundary',boundary);
    const master=await uploadMaster();const created=await call('/api/jobs',{master:master.id,mode:'electricity',year:2026,month:11,csv:csv.id,boundary:xls.id,manual:{}});assert.equal(created.status,202);
    const ready=await waitJob(created.value.id,'ready');electricityReport=ready.report;assert.equal(ready.report.targetColumn,'DL');assert.equal(ready.report.totals.total,18390888);assert.equal(ready.report.rows.length,224);
    assert.equal(ready.report.missing.length,0);assert.equal(ready.report.monthlyLarge.length,88);
    const summary=await fetch(url+ready.files.find(f=>f.key==='summary').url,{headers:{cookie}});assert.equal(summary.status,200);
    await call(`/api/jobs/${ready.id}/apply`,{ackPending:true});const done=await waitJob(ready.id,'done');
    assert.equal(done.verification.otherMonthsPreserved,true);assert.equal(done.verification.otherSheetsPreserved,true);
    assert.equal(await hash(raw),before[0]);assert.equal(await hash(boundary),before[1]);
    console.log('Electricity actual-data run:',done.id);
  });
  test('combined November: mixed CSV/XLSX inputs match every native-format building',{timeout:360000},async t=>{
    const raw=await sourceFixture('gas','도시가스_26년11월.xlsx'),csvFile=await sourceFixture('csv','20261221_174740_전체.csv'),boundaryFile=await sourceFixture('boundary','(종합)★목표관리 경계 내 전기사용 현황(`26.11.).xls');
    const state=JSON.parse(await fs.readFile(path.join(workspace,'공시자료 웹/.data/state.json'),'utf8')),master=state.assets[state.defaults.master].path;
    const originals=[raw,csvFile,boundaryFile,master],before=await Promise.all(originals.map(hash));
    const fixtureDirectory=await fs.mkdtemp(path.join(appRoot,'.data','mixed-format-'));
    t.after(async()=>{const resolved=await fs.realpath(fixtureDirectory),parent=await fs.realpath(path.join(appRoot,'.data'));assert.equal(path.dirname(resolved).toLowerCase(),parent.toLowerCase());await fs.rm(resolved,{recursive:true,force:true});});
    const fixture=JSON.parse(execFileSync(python,['-B',path.join(appRoot,'make_format_fixtures.py'),'--gas',raw,'--ams',csvFile,'--boundary',boundaryFile,'--out',fixtureDirectory],{encoding:'utf8',windowsHide:true,env:{...process.env,PYTHONUTF8:'1'}}));
    // The final end-to-end run deliberately mixes CSV gas with XLSX electricity/boundary.
    const gas=await upload('gas',fixture.gas),csv=await upload('csv',fixture.ams),boundary=await upload('boundary',fixture.boundary);
    assert.equal(gas.format,'text');assert.equal(csv.format,'xlsx');assert.equal(boundary.format,'xlsx');
    const selectedMaster=await uploadMaster();const layout=(await call(`/api/layout?master=${selectedMaster.id}&mode=both&year=2026&month=11`)).value;assert.equal(layout.valid,true);assert.equal(layout.gas.targetColumn,'DL');assert.equal(layout.electricity.targetColumn,'DL');
    const created=await call('/api/jobs',{master:selectedMaster.id,mode:'both',year:2026,month:11,gas:gas.id,csv:csv.id,boundary:boundary.id,manual:{gas:{},electricity:{}}});assert.equal(created.status,202);
    const ready=await waitJob(created.value.id,'ready');assert.equal(ready.report.combined,true);assert.equal(ready.report.gas.totals.total,781285.628);assert.equal(ready.report.electricity.totals.total,18390888);assert.equal(ready.report.pending.length,6);
    for(const [actual,expected] of [[ready.report.gas,gasReport],[ready.report.electricity,electricityReport]]){
      assert.deepEqual(actual.rows.map(r=>[r.code,r.current]),expected.rows.map(r=>[r.code,r.current]));
      assert.deepEqual(actual.totals,expected.totals);
    }
    assert.deepEqual(ready.files.map(f=>f.key).sort(),['review','summary']);assert.equal(ready.report.gas.rows.length,219);assert.equal(ready.report.electricity.rows.length,224);
    assert.equal((await call(`/api/jobs/${ready.id}/apply`,{})).status,400);assert.equal((await call(`/api/jobs/${ready.id}/apply`,{ackPending:true})).status,202);
    const done=await waitJob(ready.id,'done');assert.equal(done.verification.combined,true);assert.equal(done.verification.gas.verified,true);assert.equal(done.verification.electricity.verified,true);assert.equal(done.verification.otherMonthsPreserved,true);assert.equal(done.verification.otherSheetsPreserved,true);
    assert.deepEqual(done.files.map(f=>f.key).sort(),['master','review','summary']);
    for(const file of done.files){const r=await fetch(url+file.url,{headers:{cookie}});assert.equal(r.status,200);assert.equal(Buffer.from(await r.arrayBuffer()).subarray(0,2).toString(),'PK');}
    assert.deepEqual(await Promise.all(originals.map(hash)),before);console.log('Combined actual-data run:',done.id);
  });
}
