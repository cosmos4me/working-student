import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {deploymentConfig,accessControl} from './deployment_security.mjs';
import {appRoot} from './engine.mjs';
import {proxyConfiguration,build} from '../deployment/build-vercel.mjs';

const secret='test-origin-'.repeat(4),password='test-password-only-1234';
const config=()=>deploymentConfig({ENERGY_DEPLOYED:'1',ENERGY_ACCESS_PASSWORD:password,ENERGY_ORIGIN_SECRET:secret,ENERGY_APP_DATA:'/data',PORT:'8768'});
const request=()=>({headers:{'x-origin-secret':secret,'x-working-student-host':'working-student.test','x-working-student-proto':'https',origin:'https://working-student.test','x-real-ip':'127.0.0.1'}});
test('deployment refuses missing password, origin secret and persistent data path',()=>{
  const good={ENERGY_DEPLOYED:'1',ENERGY_ACCESS_PASSWORD:password,ENERGY_ORIGIN_SECRET:secret,ENERGY_APP_DATA:'/data'};
  for(const key of ['ENERGY_ACCESS_PASSWORD','ENERGY_ORIGIN_SECRET','ENERGY_APP_DATA'])assert.throws(()=>deploymentConfig({...good,[key]:''}));
  assert.equal(deploymentConfig({}).bind,'127.0.0.1');assert.equal(config().bind,'0.0.0.0');
});
test('only the configured proxy and matching browser origin can reach the backend',()=>{
  const access=accessControl(config()),r=request();assert.equal(access.request(r),'https://working-student.test');
  for(const changed of [{'x-origin-secret':'wrong'},{origin:'https://other.test'},{'x-working-student-proto':'http'},{'x-working-student-host':'bad.test/path'}])assert.throws(()=>access.request({...r,headers:{...r.headers,...changed}}));
  assert.equal(access.request({...r,headers:{...r.headers,'x-forwarded-host':'load-balancer.test','x-forwarded-proto':'http'}}),'https://working-student.test');
});
test('login cookies expire and logout invalidates access; failed attempts are limited',()=>{
  let time=0;const access=accessControl(config(),{now:()=>time}),r=request();assert.equal(access.loggedIn(r),false);
  const result=access.login(r,password);assert.match(result,/HttpOnly; Secure; SameSite=Strict/);r.headers.cookie=result.split(';')[0];assert.equal(access.loggedIn(r),true);
  access.logout(r);assert.equal(access.loggedIn(r),false);r.headers.cookie=access.login(r,password).split(';')[0];time=13*3600000;assert.equal(access.loggedIn(r),false);
  for(let i=0;i<5;i++)assert.throws(()=>access.login(r,'bad'),e=>e.status===401);assert.throws(()=>access.login(r,password),e=>e.status===429);time+=16*60000;assert.doesNotThrow(()=>access.login(r,password));
});
test('Vercel build proxies all paths without publishing backend secrets as static assets',async()=>{
  const env={ENERGY_BACKEND_URL:'https://backend.example.com',ENERGY_ORIGIN_SECRET:secret};const routes=proxyConfiguration(env).routes;assert.equal(routes[0].dest,'https://backend.example.com/$1');assert.equal(routes[0].transforms[0].op,'set');
  for(const url of [undefined,'http://backend.example.com','https://user:pass@backend.example.com','https://backend.example.com/path','https://localhost'])assert.throws(()=>proxyConfiguration({...env,ENERGY_BACKEND_URL:url}));
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'working-student-build-'));
  try{await build(env,root);assert.deepEqual(await fs.readdir(path.join(root,'.vercel/output/static')),[]);const raw=await fs.readFile(path.join(root,'.vercel/output/config.json'),'utf8'),content=JSON.parse(raw);assert.equal(content.version,3);assert.ok(!raw.includes(secret));assert.ok(raw.includes('$host'));}finally{assert.equal(path.dirname(root),os.tmpdir());await fs.rm(root,{recursive:true,force:true});}
});
test('deployed HTTP flow: protected login, EVS ZIP, logout and restart persistence',{timeout:90000},async t=>{
  const base=path.join(appRoot,'.data','deployment-tests');await fs.mkdir(base,{recursive:true});const data=await fs.mkdtemp(path.join(base,'run-')),port=8768,url=`http://127.0.0.1:${port}`;let child;
  const originSecret=randomBytes(24).toString('hex');const headers={'x-origin-secret':originSecret,'x-working-student-host':'working-student.test','x-working-student-proto':'https',origin:'https://working-student.test','x-real-ip':'127.0.0.1'};
  async function stop(){if(child?.exitCode===null){child.kill();await once(child,'exit');}}
  async function start(){let log='';child=spawn(process.execPath,[path.join(appRoot,'server.mjs')],{windowsHide:true,env:{...process.env,ENERGY_DEPLOYED:'1',ENERGY_SPREADSHEET_ENGINE:'portable',ENERGY_ACCESS_PASSWORD:password,ENERGY_ORIGIN_SECRET:originSecret,ENERGY_APP_DATA:data,PORT:String(port)}});child.stdout.on('data',x=>log+=x);child.stderr.on('data',x=>log+=x);for(let i=0;i<100&&!log.includes('Server:');i++)await new Promise(r=>setTimeout(r,50));assert.match(log,/Server:/);}
  t.after(async()=>{await stop();const resolved=await fs.realpath(data),root=await fs.realpath(base);assert.equal(path.dirname(resolved).toLowerCase(),root.toLowerCase());await fs.rm(resolved,{recursive:true,force:true});});
  let cookie='',token='';
  async function call(route,body,extra={}){const response=await fetch(url+route,{method:body===undefined?'GET':'POST',headers:{...headers,cookie,'X-Local-Token':token,...(body===undefined?{}:{'Content-Type':'application/json'}),...extra},body:body===undefined?undefined:JSON.stringify(body),redirect:'manual'});return response;}
  async function login(){const response=await call('/api/login',{password});assert.equal(response.status,200);cookie=response.headers.get('set-cookie').split(';')[0];const page=await call('/');assert.equal(page.status,200);cookie+='; '+page.headers.get('set-cookie').split(';')[0];const html=await page.text();token=html.match(/name="local-token" content="([a-f0-9]+)"/)[1];assert.ok(!html.includes('파일은 외부 서버로 전송되지 않습니다.'));}
  await start();assert.equal((await fetch(url+'/api/health')).status,200);assert.equal((await fetch(url+'/')).status,404);assert.equal((await call('/')).status,302);assert.equal((await call('/api/jobs')).status,401);
  assert.equal((await call('/api/login',{password},{origin:'https://evil.test'})).status,403);await login();assert.equal((await call('/api/bootstrap')).status,200);
  const form=new FormData();form.append('file',new Blob(['AE_LOCATION,AE_DATE,AE_VALUE\n111,2026-11-01 00:00,3']),'202611.csv');const upload=await fetch(url+'/api/upload?kind=ebvs',{method:'POST',headers:{...headers,cookie,'X-Local-Token':token},body:form});assert.equal(upload.status,201);const input=await upload.json();
  const begin=await call('/api/series/jobs',{mode:'ebvs',year:2026,month:11,inputs:[input.id]});assert.equal(begin.status,202);let job=await begin.json();
  for(let i=0;i<150&&!['done','error'].includes(job.status);i++){await new Promise(r=>setTimeout(r,100));job=await (await call('/api/series/jobs/'+job.id)).json();}assert.equal(job.status,'done',job.error);assert.equal((await call(job.files[0].url)).status,200);
  assert.equal((await call('/api/logout',{})).status,200);assert.equal((await call(job.files[0].url)).status,401);await login();await stop();await start();assert.equal((await call('/api/jobs')).status,401);await login();assert.equal((await call(job.files[0].url)).status,200);
});
