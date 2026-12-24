// In-memory DOM unit tests, not browser automation. No files are uploaded.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const source=await fs.readFile(new URL('./public/app.js',import.meta.url),'utf8');
class Node {
  constructor(){this.value='';this.options=[];this.content='test-token';this.disabled=true;this.dataset={};this.classes=new Set();this.classList={add:x=>this.classes.add(x),remove:x=>this.classes.delete(x),toggle:(x,on)=>on?this.classes.add(x):this.classes.delete(x)};}
  add(option){this.options.push(option);if(!this.value)this.value=option.value;}
  addEventListener(){}
  setAttribute(){}
  replaceChildren(...children){this.children=children;}
  showModal(){this.open=true;}
  close(){this.open=false;}
  closest(){return {querySelectorAll:()=>Array.from({length:6},()=>new Node())};}
}
const response=value=>({ok:true,status:200,json:async()=>value});
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
async function app(){
  const nodes=new Map();const node=key=>{if(!nodes.has(key))nodes.set(key,new Node());return nodes.get(key);};
  const network={upload:async()=>response({id:'new',name:'new.xlsx',size:1}),request:null};const timers=new Map();let nextTimer=0;
  const boot={defaults:{sfims:'sfims',summary:'summary'},assets:['sfims','summary'].map(id=>({id,kind:id,available:true})),year:2026,month:11,runtime:{python:true,artifact:true}};
  const context=vm.createContext({
    document:{querySelector:node,querySelectorAll:()=>[],createElement:()=>new Node()},
    Option:function(text,value){this.text=text;this.value=value;},FormData:class{append(){}},
    fetch:async (url,options)=>url==='/api/bootstrap'?response(boot):network.request?network.request(url,options):network.upload(url),
    setTimeout:(callback,delay)=>{const id=++nextTimer;timers.set(id,{callback,delay});return id;},clearTimeout:id=>timers.delete(id),console,
  });
  vm.runInContext(source,context);await new Promise(setImmediate);
  vm.runInContext('S.uploads.master={id:"master",name:"current.xlsx"};mode("gas");S.layout={valid:true,targetColumn:"DL"};updateContext()',context);
  return {node,network,timers,evaluate:code=>vm.runInContext(code,context)};
}
const job=(id,status='ready')=>({id,year:2026,month:11,mode:'gas',status,progress:100,files:[],report:{mapping:'',pending:[],totals:{total:1,previousValidated:216},yearComparisonAvailable:true,yearlyLarge:[],monthlyLarge:[],missing:[],yearZero:[],rows:[]}});

test('failed replacement clears the old selected source and disables calculation',async()=>{
  const h=await app();
  h.evaluate('S.uploads.gas={id:"old"};updateContext()');assert.equal(h.node('#calculate').disabled,false);
  await assert.rejects(h.evaluate('upload("gas",{name:"too-big.xlsx",size:33554433})'));
  assert.equal(h.evaluate('S.uploads.gas'),undefined);assert.equal(h.node('#calculate').disabled,true);
});

test('out-of-order uploads cannot replace the latest choice or clear its busy state',async()=>{
  const h=await app();const first=deferred(),last=deferred();let calls=0;
  h.network.upload=()=>++calls===1?first.promise:last.promise;
  const oldUpload=h.evaluate('upload("gas",{name:"older.xlsx",size:1})');
  const newUpload=h.evaluate('upload("gas",{name:"latest.xlsx",size:1})');
  first.resolve(response({id:'older',name:'older.xlsx',size:1}));await oldUpload;
  assert.equal(h.evaluate('S.uploads.gas'),undefined);assert.equal(h.evaluate('S.loading.has("gas")'),true);assert.equal(h.node('#calculate').disabled,true);
  last.resolve(response({id:'latest',name:'latest.xlsx',size:1}));await newUpload;
  assert.equal(h.evaluate('S.uploads.gas.id'),'latest');assert.equal(h.evaluate('S.loading.size'),0);assert.equal(h.node('#calculate').disabled,false);
});

test('opening a previous result does not enable calculation without required files',async()=>{
  const h=await app();
  h.evaluate(`openJob({id:'old-job',year:2026,month:11,mode:'gas',status:'ready',progress:100,files:[],report:{mapping:'',pending:[],totals:{total:1,previousValidated:216},yearComparisonAvailable:true,yearlyLarge:[],monthlyLarge:[],missing:[],yearZero:[],rows:[]}})`);
  assert.equal(h.node('#calculate').disabled,true);
  assert.equal(h.node('#year').options[0].value,'2015');
});

test('layout refresh cannot enable a second calculation while the first request is pending',async()=>{
  const h=await app(),pending=deferred();let requests=0;
  h.evaluate('S.uploads.gas={id:"raw"};updateContext()');
  h.network.request=(url,options)=>{if(options.method==='POST'){requests++;return pending.promise;}return response(job('new'));};
  const first=h.evaluate('startCalculation()');h.evaluate('updateContext()');
  assert.equal(h.node('#calculate').disabled,true);await h.evaluate('startCalculation()');assert.equal(requests,1);
  pending.resolve(response(job('new')));await first;
});

test('changing the month while a calculation starts does not reopen the old month',async()=>{
  const h=await app(),pending=deferred();h.network.request=()=>pending.promise;
  h.evaluate('S.uploads.gas={id:"raw"};updateContext()');const first=h.evaluate('startCalculation()');
  h.node('#month').value='12';h.evaluate('invalidate()');pending.resolve(response(job('old-month')));await first;
  assert.equal(h.evaluate('S.job'),null);assert.match(h.node('#context-month').textContent,/12월/);
});

test('a temporary polling failure is retried and the completed result is restored',async()=>{
  const h=await app();h.evaluate('S.job={id:"active",status:"running"}');h.network.request=async()=>{throw Error('temporary disconnect');};
  await h.evaluate('poll("active")');const retry=[...h.timers.values()].find(t=>t.delay===2500);assert.ok(retry);
  h.network.request=()=>response(job('active'));await retry.callback();assert.equal(h.evaluate('S.job.status'),'ready');
});

test('a server-session change gives refresh guidance rather than retrying forever',async()=>{
  const h=await app();h.evaluate('S.job={id:"active",status:"running"}');h.network.request=async()=>({ok:false,status:401,json:async()=>({error:'refresh required'})});
  await h.evaluate('poll("active")');assert.match(h.node('#progress-text').textContent,/새로고침/);assert.ok(![...h.timers.values()].some(t=>t.delay===2500));
});

test('an old confirmation cannot apply to a newly selected job',async()=>{
  const h=await app();let requests=0;h.network.request=async()=>{requests++;return response({});};
  h.evaluate(`openJob(${JSON.stringify(job('first'))});confirm('apply');S.job=${JSON.stringify(job('second'))}`);
  await h.evaluate('runConfirmation()');assert.equal(requests,0);assert.equal(h.node('#confirm-dialog').open,false);
});

test('out-of-order history responses retain the most recently selected result',async()=>{
  const h=await app(),first=deferred(),last=deferred();h.network.request=url=>url.endsWith('/first')?first.promise:last.promise;
  const a=h.evaluate('loadHistoryJob("first")'),b=h.evaluate('loadHistoryJob("last")');
  last.resolve(response(job('last')));await b;first.resolve(response(job('first')));await a;assert.equal(h.evaluate('S.job.id'),'last');
});

test('a historical result displays its own verified target rather than the latest template',async()=>{
  const h=await app(),j=job('historical');j.report.layout={targetColumn:'DT',previousColumn:'DS'};
  h.evaluate(`openJob(${JSON.stringify(j)})`);assert.match(h.node('#context-column').textContent,/DT열/);
});

test('an obsolete year lookup never overwrites the newly selected period',async()=>{
  const h=await app(),old=deferred();h.network.request=()=>old.promise;
  const query=h.evaluate('refreshLayout(S.layoutKey,"master","gas",2026,11)');
  h.node('#year').value='2027';h.node('#month').value='4';h.evaluate('invalidate();S.layout={valid:true,targetColumn:"DU",projected:true};updateContext()');
  old.resolve(response({valid:true,targetColumn:'DL'}));await query;assert.equal(h.evaluate('S.layout.targetColumn'),'DU');
});

test('a missing registered baseline prevents starting a calculation',async()=>{
  const h=await app();h.evaluate('S.boot.assets.find(a=>a.id==="sfims").available=false;S.uploads.gas={id:"raw"};updateContext()');
  assert.equal(h.node('#calculate').disabled,true);
});

test('baseline settings cannot be saved before an upload finishes or submitted twice',async()=>{
  const h=await app(),pending=deferred();let requests=0;h.network.request=()=>{requests++;return pending.promise;};
  h.evaluate('S.loading.add("summary")');await h.evaluate('saveSettings()');assert.equal(requests,0);
  h.evaluate('S.loading.delete("summary")');const first=h.evaluate('saveSettings()');await h.evaluate('saveSettings()');assert.equal(requests,1);assert.equal(h.node('#save-settings').disabled,true);
  pending.resolve(response({}));await first;assert.equal(h.node('#save-settings').disabled,false);
});

test('a failed download leaves the current result open and explains the problem',async()=>{
  const h=await app();h.evaluate(`openJob(${JSON.stringify(job('result'))})`);
  h.network.request=async()=>({ok:false,status:409,json:async()=>({error:'결과 파일이 변경됐습니다. 다시 계산하세요.'})});
  await h.evaluate('downloadFile({url:"/api/jobs/result/download/master",name:"result.xlsx"})');
  assert.equal(h.evaluate('S.job.id'),'result');assert.match(h.node('#toast').textContent,/다시 계산/);
});

test('combined scope displays all three uploads and requires all of them',async()=>{
  const h=await app();h.evaluate('mode("both");S.layout={valid:true,gas:{targetColumn:"DL"},electricity:{targetColumn:"DL"}};S.uploads.gas={id:"gas"};updateContext()');
  assert.equal(h.node('#gas-fields').classes.has('hidden'),false);assert.equal(h.node('#electricity-fields').classes.has('hidden'),false);assert.equal(h.node('#calculate').disabled,true);
  h.evaluate('S.uploads.csv={id:"csv"};updateContext()');assert.equal(h.node('#calculate').disabled,true);
  h.evaluate('S.uploads.boundary={id:"boundary"};updateContext()');assert.equal(h.node('#calculate').disabled,false);
  assert.equal(h.node('#new-file-count').textContent,'새 자료 3개');assert.match(h.node('#context-column').textContent,/가스 DL열 \/ 전기 DL열/);
  h.evaluate('S.boot.assets.find(a=>a.id==="summary").available=false;updateContext()');assert.equal(h.node('#calculate').disabled,true);
});

test('single-energy scope hides the other group and only needs its own files',async()=>{
  const h=await app();h.evaluate('mode("electricity");S.layout={valid:true,targetColumn:"DL"};S.uploads={master:{id:"master"},csv:{id:"c"},boundary:{id:"b"}};updateContext()');
  assert.equal(h.node('#gas-fields').classes.has('hidden'),true);assert.equal(h.node('#electricity-fields').classes.has('hidden'),false);assert.equal(h.node('#calculate').disabled,false);
  h.evaluate('mode("gas");S.layout={valid:true,targetColumn:"DL"};S.uploads={master:{id:"master"},gas:{id:"g"}};updateContext()');assert.equal(h.node('#calculate').disabled,false);
});

test('combined submission keeps gas and electric manual readings separate',async()=>{
  const h=await app();h.evaluate('mode("both");S.layout={valid:true,gas:{targetColumn:"DL"},electricity:{targetColumn:"DL"}};S.uploads={master:{id:"master"},gas:{id:"g"},csv:{id:"c"},boundary:{id:"b"}};updateContext()');
  for(const key of ['43_2','56_1','303']){h.node('#manual-'+key).value='12';h.node('#manual-electricity-'+key).value='34';}
  let body;h.network.request=async(url,options)=>{body=JSON.parse(options.body);return response({...job('combined','queued'),mode:'both'});};
  await h.evaluate('startCalculation()');assert.deepEqual(body.manual,{gas:{'43_2':'12','56_1':'12','303':'12'},electricity:{'43_2':'34','56_1':'34','303':'34'}});assert.equal(body.mode,'both');
});

test('combined review switches energy while confirmation still applies the same parent job',async()=>{
  const h=await app(),g=job('g').report,e=job('e').report;g.mode='gas';e.mode='electricity';g.totals.total=10;e.totals.total=20;g.layout={targetColumn:'DL'};e.layout={targetColumn:'DL'};
  const j={...job('combined'),mode:'both',report:{combined:true,gas:g,electricity:e,pending:[{energy:'gas'}],layout:{gas:g.layout,electricity:e.layout}}};
  h.evaluate(`mode("both");openJob(${JSON.stringify(j)});selectReview("electricity");confirm("apply")`);
  assert.equal(h.node('#metric-total').textContent,'20');assert.equal(h.evaluate('S.job.id'),'combined');assert.equal(h.evaluate('S.confirm.id'),'combined');assert.match(h.node('#confirm-text').textContent,/가스 DL열 \/ 전기 DL열/);assert.equal(h.node('#confirm-action').disabled,true);
});

test('saved templates or historical results never substitute for a fresh master upload',async()=>{
  const h=await app();h.evaluate('delete S.uploads.master;S.uploads.gas={id:"raw"};updateContext()');assert.equal(h.node('#calculate').disabled,true);assert.match(h.node('#form-hint').textContent,/새로 업로드/);
  h.evaluate(`openJob(${JSON.stringify(job('historical'))})`);assert.equal(h.node('#calculate').disabled,true);
});

test('starting a job consumes only its selected master and requires a new upload',async()=>{
  const h=await app();h.evaluate('S.uploads.gas={id:"raw"};updateContext()');h.network.request=async()=>response(job('new'));
  await h.evaluate('startCalculation()');assert.equal(h.evaluate('S.uploads.master'),undefined);assert.equal(h.node('#calculate').disabled,true);assert.match(h.node('#master-file-state').textContent,/다음 작업/);
});

test('a new master selected during a pending start is retained',async()=>{
  const h=await app(),pending=deferred();h.evaluate('S.uploads.gas={id:"raw"};updateContext()');h.network.request=()=>pending.promise;
  const start=h.evaluate('startCalculation()');h.evaluate('S.uploads.master={id:"newer-master"};invalidate()');pending.resolve(response(job('old-request')));await start;assert.equal(h.evaluate('S.uploads.master.id'),'newer-master');
});

test('template management has two replacement fields and no history dropdown',async()=>{
  const h=await app();await h.evaluate('settings()');const html=h.node('#settings-fields').innerHTML;assert.ok(!html.includes('<select'));assert.ok(!html.includes('setting-upload="master"'));assert.equal((html.match(/data-setting-upload=/g)??[]).length,2);
});

test('failed template replacement cannot accidentally save an older unsaved choice',async()=>{
  const h=await app();h.evaluate('S.templateDraft.sfims={id:"old-draft"}');await assert.rejects(h.evaluate('upload("sfims",{size:33554433})'));
  assert.equal(h.evaluate('S.templateDraft.sfims'),undefined);assert.match(h.node('#setting-sfims-name').textContent,/현재 양식을 유지/);
});
