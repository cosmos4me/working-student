import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {InputFiles} from './input_files.mjs';
const root=new URL('./.data/storage-tests/',import.meta.url);
async function fixture(t){
  await fs.mkdir(root,{recursive:true});const base=await fs.mkdtemp(path.join(fileURLToPath(root),'run-'));
  const state={assets:{},defaults:{},revision:0},saved=[];const store=new InputFiles(base,state,async()=>saved.push(JSON.stringify(state)));await store.init();
  t.after(async()=>{const resolved=await fs.realpath(base),parent=await fs.realpath(root);assert.equal(path.dirname(resolved).toLowerCase(),parent.toLowerCase());await fs.rm(resolved,{recursive:true,force:true});});
  return {store,state,saved,base};
}
const exists=file=>fs.access(file).then(()=>true,()=>false);

test('uploads are temporary and do not add registry entries',async t=>{
  const {store,state,saved}=await fixture(t);const a=await store.upload('master','master.xlsx',Buffer.from('abc'));
  assert.deepEqual(state.assets,{});assert.equal(saved.length,0);assert.equal((await store.acquire(a.id,'master')).asset.path,a.path);await assert.rejects(store.acquire('missing','master'));
});
test('master is exclusively claimed, consumed once and then removed',async t=>{
  const {store}=await fixture(t),a=await store.upload('master','master.xlsx',Buffer.from('abc'));
  const lease=await store.acquire(a.id,'master',{claim:true});await assert.rejects(store.acquire(a.id,'master',{claim:true}));await lease.release({consume:true});assert.equal(await exists(a.path),false);await assert.rejects(store.acquire(a.id,'master'));
});
test('replacement waits for a snapshot reader before deleting its temporary input',async t=>{
  const {store}=await fixture(t),a=await store.upload('gas','old.xlsx',Buffer.from('old')),lease=await store.acquire(a.id,'gas');
  await store.upload('gas','new.xlsx',Buffer.from('new'),a.id);assert.equal(await exists(a.path),true);await assert.rejects(store.acquire(a.id,'gas'));await lease.release();assert.equal(await exists(a.path),false);
});
test('only one managed template per role remains and identical uploads deduplicate',async t=>{
  const {store,state}=await fixture(t);let a=await store.upload('sfims','a.xlsx',Buffer.from('one'));let r=await store.updateTemplates({sfims:a.id});const first=r.assets[0];assert.equal(await exists(a.path),false);
  a=await store.upload('sfims','same.xlsx',Buffer.from('one'));r=await store.updateTemplates({sfims:a.id});assert.equal(r.assets[0].path,first.path);assert.equal((await fs.readdir(path.dirname(first.path))).length,1);
  a=await store.upload('sfims','b.xlsx',Buffer.from('two'));r=await store.updateTemplates({sfims:a.id});assert.equal(await exists(first.path),false);assert.equal(Object.keys(state.assets).length,1);assert.equal(r.assets[0].name,'b.xlsx');
});
test('replacing a template does not invalidate a running snapshot read',async t=>{
  const {store}=await fixture(t);let a=await store.upload('summary','a.xlsx',Buffer.from('one'));let r=await store.updateTemplates({summary:a.id});const old=r.assets[0],lease=await store.acquire(old.id,'summary');
  a=await store.upload('summary','b.xlsx',Buffer.from('two'));await store.updateTemplates({summary:a.id});assert.equal(await fs.readFile(old.path,'utf8'),'one');await lease.release();assert.equal(await exists(old.path),false);
});
test('invalid settings apply nothing and master cannot be registered',async t=>{
  const {store,state}=await fixture(t),a=await store.upload('sfims','a.xlsx',Buffer.from('one'));
  await assert.rejects(store.updateTemplates({sfims:a.id,summary:'missing'}));assert.deepEqual(state.defaults,{});assert.deepEqual(state.assets,{});await assert.rejects(store.updateTemplates({master:a.id}));
});
test('failed persistence restores the old template and releases uploaded files for retry',async t=>{
  const {store,state}=await fixture(t),a=await store.upload('summary','a.xlsx',Buffer.from('one'));const persist=store.persist;store.persist=async()=>{throw Error('test write failure');};
  await assert.rejects(store.updateTemplates({summary:a.id}));assert.deepEqual(state.defaults,{});assert.equal(await exists(a.path),true);store.persist=persist;await store.updateTemplates({summary:a.id});assert.ok(state.defaults.summary);
});
test('expired unused uploads are cleaned without deleting an active reader',async t=>{
  const {store}=await fixture(t),a=await store.upload('gas','a.xlsx',Buffer.from('one')),lease=await store.acquire(a.id,'gas');a.expiresAt=0;await store.sweep();assert.equal(await exists(a.path),true);await lease.release();assert.equal(await exists(a.path),false);
});
test('cleanup rejects targets outside its own upload root',async t=>{
  const {store,base}=await fixture(t);await assert.rejects(store.removePendingDirectory(base));
});
