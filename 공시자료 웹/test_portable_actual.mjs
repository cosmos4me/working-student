// Opt-in local regression. No actual monthly data is committed or uploaded.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {appRoot,workspace,spreadsheetEngine,plan,apply,hash} from './engine.mjs';

test('portable engine reproduces real November gas, electricity and combined results',{skip:process.env.ENERGY_RUN_ACTUAL!=='1',timeout:360000},async()=>{
  assert.equal(spreadsheetEngine,'portable');const state=JSON.parse(await fs.readFile(path.join(appRoot,'.data/state.json'),'utf8'));
  async function source(kind,name){
    if(!name){const a=state.assets[state.defaults[kind]];assert.ok(a);await fs.access(a.path);return a.path;}
    const local=path.join(workspace,kind==='gas'?'가스':'전기',name);if(await fs.access(local).then(()=>true,()=>false))return local;
    const found=new Map();for(const a of Object.values(state.assets))if(a.kind===kind&&a.name===name&&await fs.access(a.path).then(()=>true,()=>false))found.set(await hash(a.path),a.path);assert.equal(found.size,1,'Provide one unambiguous local source: '+name);return [...found.values()][0];
  }
  const originals={master:await source('master'),sfims:await source('sfims'),summary:await source('summary'),gas:await source('gas','도시가스_26년11월.xlsx'),csv:await source('csv','20261221_174740_전체.csv'),boundary:await source('boundary','(종합)★목표관리 경계 내 전기사용 현황(`26.11.).xls')};
  const before=Object.fromEntries(await Promise.all(Object.entries(originals).map(async([key,file])=>[key,await hash(file)])));
  const base=path.join(appRoot,'.data','portable-actual-tests');await fs.mkdir(base,{recursive:true});const root=await fs.mkdtemp(path.join(base,'run-'));
  try{
    for(const mode of ['gas','electricity','both']){
      const work=path.join(root,mode);await fs.mkdir(work);const inputs={};
      const roles=['master',...(mode==='electricity'?[]:['gas','sfims']),...(mode==='gas'?[]:['csv','boundary','summary'])];
      for(const role of roles){inputs[role]=path.join(work,role+path.extname(originals[role]));await fs.copyFile(originals[role],inputs[role]);}
      const outputMaster=path.join(work,'result.xlsx');await fs.copyFile(inputs.master,outputMaster);
      const config={mode,year:2026,month:11,sourceMonth:11,manual:mode==='both'?{gas:{},electricity:{}}:{},inputs,work,outputMaster,summaryOutput:mode==='gas'?null:path.join(work,'summary.xlsx'),calculation:path.join(work,'calculation.json'),configPath:path.join(work,'config.json')};await fs.writeFile(config.configPath,JSON.stringify(config));const job={config,step:'Start',progress:0,log:''};
      const progress=async()=>{};await plan(job,progress);const gas=mode==='both'?job.report.gas:mode==='gas'?job.report:null,electricity=mode==='both'?job.report.electricity:mode==='electricity'?job.report:null;
      if(gas){assert.equal(gas.totals.total,781285.628);assert.equal(gas.targetColumn,'DL');assert.equal(gas.pending.length,3);assert.equal(gas.rows.length,219);}
      if(electricity){assert.equal(electricity.totals.total,18390888);assert.equal(electricity.targetColumn,'DL');assert.equal(electricity.rows.length,224);assert.equal(electricity.missing.length,0);}
      await apply(job,progress);assert.equal(job.verification.otherMonthsPreserved,true);assert.equal(job.verification.otherSheetsPreserved,true);assert.ok((await fs.stat(path.join(work,'검토목록.xlsx'))).size>1000);
      console.log('Portable actual data verified:',mode);
    }
    for(const [role,file] of Object.entries(originals))assert.equal(await hash(file),before[role],role+' original changed');
  }finally{
    const resolved=await fs.realpath(root),parent=await fs.realpath(base);assert.equal(path.dirname(resolved).toLowerCase(),parent.toLowerCase());await fs.rm(resolved,{recursive:true,force:true});
  }
});
