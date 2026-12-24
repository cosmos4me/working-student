import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserClient} from './client.mjs';
import {MemoryStore} from './store.mjs';
import '../공시자료 웹/public/series_settings.js';

test('browser inputs, result download and saved history work without a server',async()=>{
  const store=new MemoryStore();const rpc={call:async(action,data)=>{
    if(action==='write'||action==='remove')return {};
    if(action==='layout')return {valid:true,targetColumn:'DL'};
    if(action==='plan')return {report:{pending:[],rows:[]},files:[{key:'review',name:'검토목록.xlsx',path:'/data/review'}]};
    if(action==='apply')return {verification:{verified:true},files:[{key:'master',name:'통합시트.xlsx',path:'/data/master'},{key:'review',name:'검토목록.xlsx',path:'/data/review'}]};
    if(action==='read')return {bytes:new Uint8Array([80,75,3,4])};
    throw Error('Unexpected operation');
  }};
  const client=await new BrowserClient(store,rpc).init();
  async function call(url,body){return client.fetch(url,body===undefined?{}:{method:'POST',body:JSON.stringify(body)});}
  async function upload(kind,fileName,content){const form=new FormData();form.append('file',new Blob([content]),fileName);const r=await client.fetch('/api/upload?kind='+kind,{method:'POST',body:form});assert.equal(r.status,201);return r.json();}
  const template=await upload('sfims','sfims.xlsx',new Uint8Array([80,75,3,4]));assert.equal((await call('/api/settings',{sfims:template.id})).status,200);
  const master=await upload('master','master.xlsx',new Uint8Array([80,75,3,4])),raw=await upload('gas','gas.csv','a,b\n1,2');
  const response=await call('/api/jobs',{mode:'gas',year:2026,month:11,master:master.id,gas:raw.id});assert.equal(response.status,202);let job=await response.json();
  for(let i=0;i<30&&job.status!=='ready';i++){await new Promise(setImmediate);job=await (await call('/api/jobs/'+job.id)).json();}assert.equal(job.status,'ready');
  assert.equal((await call('/api/jobs',{mode:'gas',year:2026,month:11,master:master.id,gas:raw.id})).status,400);
  assert.equal((await call('/api/jobs/'+job.id+'/apply',{})).status,202);
  for(let i=0;i<30&&job.status!=='done';i++){await new Promise(setImmediate);job=await (await call('/api/jobs/'+job.id)).json();}assert.equal(job.status,'done');
  const restored=await new BrowserClient(store,rpc).init(),saved=await (await restored.fetch('/api/jobs')).json();assert.equal(saved.length,1);const file=await restored.fetch(saved[0].files.find(f=>f.key==='master').url);assert.equal(file.status,200);assert.deepEqual([...new Uint8Array(await file.arrayBuffer())],[80,75,3,4]);assert.equal((await (await restored.fetch('/api/bootstrap')).json()).assets.length,1);
});
