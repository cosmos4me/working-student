import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
const source=await fs.readFile(new URL('./public/time_series.js',import.meta.url),'utf8');
const settingsSource=await fs.readFile(new URL('./public/series_settings.js',import.meta.url),'utf8');
class Node{
  constructor(){this.value='';this.listeners={};this.options=[];this.dataset={};this.disabled=false;this.classes=new Set();this.classList={add:k=>this.classes.add(k),remove:k=>this.classes.delete(k),toggle:(k,on)=>on?this.classes.add(k):this.classes.delete(k)};}
  add(option){this.options.push(option);if(!this.value)this.value=option.value;}
  addEventListener(name,callback){this.listeners[name]=callback;}
  closest(){return this.zone??=new Node();}
  querySelectorAll(){return [];}
  replaceChildren(...nodes){this.children=nodes;}
}
const flush=()=>new Promise(setImmediate);
const files=()=>['43','56','75'].flatMap(b=>['에너지원별','용도별'].map(s=>({name:`202611_${b}_${s}.xls`,size:20})));
const response=v=>({ok:true,json:async()=>v});
const done=mode=>({id:mode+'-job',mode,year:2026,month:11,status:'done',files:[{url:'/download/'+mode,name:'result.zip'}],report:{inputRows:4,deviceCount:1,buildingCount:3,fileCount:2,notes:[],warnings:[],files:[],firstDate:'2026-11-01',lastDate:'2026-11-30'}});
async function app(){
  const nodes=new Map(),node=k=>{if(!nodes.has(k))nodes.set(k,new Node());return nodes.get(k);},requests=[],deleted=[],downloads=[];let next=0;
  const network={upload:async(url,o)=>response({id:'upload-'+(++next),name:o.body.file.name}),request:async(url,body,method)=>{
    if(method==='DELETE'){deleted.push(url);return {};}
    if(url==='/api/series/unpack')return network.unpack(body);
    if(body){requests.push(body);return {id:body.mode+'-job',mode:body.mode,year:body.year,month:body.month,status:'queued'};}
    if(url.includes('?mode='))return [];
    return done(url.includes('bems')?'bems':'ebvs');
  }};
  network.unpack=async()=>({period:'202611',files:files().map((f,i)=>({...f,id:'zip-file-'+i}))});
  const context=vm.createContext({document:{querySelector:node,createElement:()=>new Node()},Option:function(t,v){this.text=t;this.value=v;},Date,FormData:class{append(k,v){this[k]=v;}},fetch:(...a)=>network.upload(...a),api:(...a)=>network.request(...a),token:'test',esc:String,num:String,icon:()=>'',toast:()=>{},downloadFile:f=>downloads.push(f),setTimeout:()=>0,clearTimeout:()=>{}});
  vm.runInContext(settingsSource,context);vm.runInContext(source,context);await flush();
  return {node,network,requests,deleted,downloads,select:(mode,f)=>node('#'+mode+'-files').listeners.change({target:{files:f}}),start:mode=>node('#'+mode+'-run').listeners.click()};
}
test('BEMS requires all six filenames without duplicate roles',async()=>{
  const h=await app();await h.select('bems',files().slice(0,5));assert.equal(h.node('#bems-run').disabled,true);assert.match(h.node('#bems-hint').textContent,/6개/);
  const duplicate=files();duplicate[5]={...duplicate[0],name:duplicate[0].name.replace('.xls','.csv')};await h.select('bems',duplicate);assert.match(h.node('#bems-hint').textContent,/중복/);
});
test('six BEMS uploads infer the prefix and create one independent ZIP job',async()=>{
  const h=await app();await h.select('bems',files());assert.equal(h.node('#bems-year').value,'2026');assert.equal(h.node('#bems-month').value,'11');assert.equal(h.node('#bems-run').disabled,false);
  await h.start('bems');await flush();assert.equal(h.requests.length,1);assert.equal(h.requests[0].mode,'bems');assert.equal(h.requests[0].inputs.length,6);assert.equal(h.node('#bems-result').classes.has('hidden'),false);
  h.node('#bems-download').listeners.click({preventDefault(){}});assert.equal(h.downloads[0].url,'/download/bems');
});
test('BEMS blocks a mismatched selected year/month after upload',async()=>{
  const h=await app();await h.select('bems',files());h.node('#bems-month').value='12';h.node('#bems-month').listeners.change();assert.equal(h.node('#bems-run').disabled,true);assert.match(h.node('#bems-hint').textContent,/202612/);
});
test('EBVS accepts one source and does not require BEMS filenames',async()=>{
  const h=await app();await h.select('ebvs',[{name:'AMS_ELECTRIC_20261101_20261130.xls',size:30}]);assert.equal(h.node('#ebvs-run').disabled,false);await h.start('ebvs');await flush();assert.equal(h.requests[0].mode,'ebvs');assert.equal(h.requests[0].inputs.length,1);
});
test('a failed upload cannot submit a partial BEMS set',async()=>{
  const h=await app();let calls=0;h.network.upload=async(url,o)=>++calls===3?{ok:false,json:async()=>({error:'test failure'})}:response({id:'upload-'+calls,name:o.body.file.name});
  await h.select('bems',files());assert.equal(h.node('#bems-run').disabled,true);assert.equal(h.deleted.length,2);assert.match(h.node('#bems-hint').textContent,/test failure/);
});
test('an obsolete pending upload cannot revive a newer invalid selection',async()=>{
  const h=await app();let resolve;h.network.upload=()=>new Promise(r=>resolve=r);
  const first=h.select('bems',files());await h.select('bems',files().slice(0,5));resolve(response({id:'old',name:'old.xls'}));await first;assert.equal(h.node('#bems-run').disabled,true);assert.match(h.node('#bems-hint').textContent,/6개/);
});
test('EVS custom names and exclusions are sent with the job and duplicate names block it',async()=>{
  const h=await app();await h.select('ebvs',[{name:'raw.csv',size:30}]);
  h.node('#ebvs-nameMap').value='111=Test device';h.node('#ebvs-regionMap').value='1=Test region';h.node('#ebvs-excludedCodes').value='';h.node('#ebvs-nameMap').listeners.input();
  assert.equal(h.node('#ebvs-run').disabled,false);await h.start('ebvs');assert.equal(h.requests[0].settings.nameMap['111'],'Test device');assert.equal(h.requests[0].settings.excludedCodes.length,0);
  h.node('#ebvs-regionMap').value='1=Test device';h.node('#ebvs-regionMap').listeners.input();assert.equal(h.node('#ebvs-run').disabled,true);assert.match(h.node('#ebvs-hint').textContent,/중복/);
});
test('BEMS building settings update expected names and submit all six custom sources',async()=>{
  const h=await app();for(const [i,value] of ['23','43','902'].entries())h.node('#bems-building'+(i+1)).value=value;h.node('#bems-building1').listeners.input();
  assert.match(h.node('#bems-expected').innerHTML,/_902_/);
  const raw=['23','43','902'].flatMap(b=>['에너지원별','용도별'].map(s=>({name:`202611_${b}_${s}.xls`,size:20})));
  await h.select('bems',raw);assert.equal(h.node('#bems-run').disabled,false);await h.start('bems');assert.deepEqual(Array.from(h.requests[0].settings.buildings),['23','43','902']);
  h.node('#bems-building1').value='43';h.node('#bems-building1').listeners.input();assert.equal(h.node('#bems-run').disabled,true);
});
test('BEMS adds and removes building fields and submits eight sources for four buildings',async()=>{
  const h=await app();h.node('#bems-add-building').listeners.click();assert.equal(h.node('#bems-run').disabled,true);
  h.node('#bems-building4').value='902';h.node('#bems-building4').listeners.input();assert.equal(h.node('#bems-file-count').textContent,'8개');
  const raw=files().concat(['에너지원별','용도별'].map(s=>({name:`202611_902_${s}.csv`,size:20})));
  await h.select('bems',raw.slice(0,7));assert.match(h.node('#bems-hint').textContent,/8개/);assert.equal(h.node('#bems-run').disabled,true);
  await h.select('bems',raw);assert.equal(h.node('#bems-run').disabled,false);await h.start('bems');assert.equal(h.requests[0].inputs.length,8);assert.deepEqual(Array.from(h.requests[0].settings.buildings),['43','56','75','902']);
  h.node('#bems-remove4').listeners.click();assert.equal(h.node('#bems-file-count').textContent,'6개');
  h.node('#bems-reset-settings').listeners.click();assert.equal(h.node('#bems-building1').value,'43');assert.equal(h.node('#bems-building3').value,'75');
});
test('one BEMS ZIP expands to six uploads and infers the year/month from internal names',async()=>{
  const h=await app();h.node('#bems-year').value='2027';h.node('#bems-month').value='4';let uploaded=0;
  h.network.upload=async(url,o)=>{assert.match(url,/kind=bemsZip/);uploaded++;return response({id:'archive',name:o.body.file.name});};
  await h.select('bems',[{name:'자료.zip',size:100}]);assert.equal(uploaded,1);assert.equal(h.node('#bems-run').disabled,false);assert.equal(h.node('#bems-year').value,'2026');assert.equal(h.node('#bems-month').value,'11');assert.match(h.node('#bems-selected').innerHTML,/ZIP: 자료.zip/);
  await h.start('bems');assert.equal(h.requests[0].inputs.length,6);assert.equal(h.requests[0].month,11);assert.ok(h.deleted.includes('/api/uploads/archive'));
});
test('a bad ZIP is discarded and cannot enable calculation',async()=>{
  const h=await app();h.network.unpack=async()=>{throw Error('ZIP 안의 연월이 다릅니다.');};await h.select('bems',[{name:'bad.zip',size:100}]);assert.equal(h.node('#bems-run').disabled,true);assert.match(h.node('#bems-hint').textContent,/연월/);assert.equal(h.deleted.length,1);
});
test('a stale ZIP inspection never replaces a newer selected set',async()=>{
  const h=await app();let resolve;h.network.unpack=()=>new Promise(r=>resolve=r);
  const pending=h.select('bems',[{name:'old.zip',size:100}]);await flush();await h.select('bems',files().slice(0,5));resolve({files:files().map((f,i)=>({...f,id:'stale-'+i}))});await pending;
  assert.equal(h.node('#bems-run').disabled,true);assert.match(h.node('#bems-hint').textContent,/6개/);assert.equal(h.deleted.filter(s=>s.includes('/stale-')).length,6);
});
