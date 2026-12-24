import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {appRoot} from './engine.mjs';
import {preserveBaseline} from './baseline_files.mjs';

async function fixture(run){
  const base=path.join(appRoot,'.data','baseline-tests');await fs.mkdir(base,{recursive:true});const dir=await fs.mkdtemp(path.join(base,'run-'));const data=path.join(dir,'app');await fs.mkdir(path.join(data,'jobs'),{recursive:true});
  try{await run(dir,data);}finally{const real=await fs.realpath(dir),root=await fs.realpath(base);assert.equal(path.dirname(real).toLowerCase(),root.toLowerCase());await fs.rm(real,{recursive:true,force:true});}
}
async function snapshot(data,id,text,verified=true){
  const dir=path.join(data,'jobs',id);await fs.mkdir(dir);const file=path.join(dir,'summary.xlsx');await fs.writeFile(file,text);
  await fs.writeFile(path.join(dir,'job.json'),JSON.stringify({status:verified?'done':'error',verification:{verified},config:{inputs:{summary:file}}}));
}
test('a registered baseline survives moving or removing the original file',()=>fixture(async(dir,data)=>{
  const original=path.join(dir,'summary.xlsx');await fs.writeFile(original,'original contents');
  const saved=await preserveBaseline({id:'selected',name:'summary.xlsx',path:original},'summary',data);
  assert.notEqual(saved.path,original);await fs.unlink(original);
  const reopened=await preserveBaseline(saved,'summary',data);assert.equal(await fs.readFile(reopened.path,'utf8'),'original contents');
  assert.equal(await fs.access(original).then(()=>true,()=>false),false);
}));
test('one identical verified historical version can recover the selected file',()=>fixture(async(dir,data)=>{
  await snapshot(data,'a','same');await snapshot(data,'b','same');
  const restored=await preserveBaseline({id:'selected',name:'summary.xlsx',path:path.join(dir,'missing.xlsx')},'summary',data);
  assert.equal(restored.available,true);assert.equal(await fs.readFile(restored.path,'utf8'),'same');assert.match(restored.source,/복구/);
}));
test('ambiguous historical versions never silently replace the selection',()=>fixture(async(dir,data)=>{
  await snapshot(data,'a','first');await snapshot(data,'b','different');
  const original=path.join(dir,'missing.xlsx');const result=await preserveBaseline({id:'selected',name:'summary.xlsx',path:original},'summary',data);
  assert.equal(result.available,false);assert.equal(result.path,original);
}));
test('failed or unverified jobs are not used as recovery sources',()=>fixture(async(dir,data)=>{
  await snapshot(data,'failed','unverified',false);
  assert.equal((await preserveBaseline({id:'selected',name:'summary.xlsx',path:path.join(dir,'missing.xlsx')},'summary',data)).available,false);
}));
test('concurrent registrations keep a complete identical cached copy',()=>fixture(async(dir,data)=>{
  const file=path.join(dir,'summary.xlsx');await fs.writeFile(file,'complete contents');const a={id:'selected',name:'summary.xlsx',path:file};
  const values=await Promise.all([preserveBaseline(a,'summary',data),preserveBaseline(a,'summary',data)]);
  assert.equal(values[0].path,values[1].path);assert.equal(await fs.readFile(values[0].path,'utf8'),'complete contents');
}));
