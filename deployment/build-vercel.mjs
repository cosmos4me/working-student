import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export function proxyConfiguration(env){
  const backend=new URL(env.ENERGY_BACKEND_URL??'https://missing.invalid');
  if(!env.ENERGY_BACKEND_URL||backend.protocol!=='https:'||backend.username||backend.password||backend.pathname!=='/'||backend.search||backend.hash||['localhost','127.0.0.1','missing.invalid'].includes(backend.hostname))throw Error('ENERGY_BACKEND_URL에 계산 서버의 HTTPS 주소를 설정하세요.');
  const secret=env.ENERGY_ORIGIN_SECRET;
  if(typeof secret!=='string'||secret.length<32)throw Error('ENERGY_ORIGIN_SECRET은 계산 서버와 같은 32자 이상의 값이어야 합니다.');
  return {version:3,routes:[{src:'/(.*)',dest:backend.origin+'/$1',transforms:[
    {type:'request.headers',op:'set',target:{key:'x-origin-secret'},args:'$ENERGY_ORIGIN_SECRET',env:['ENERGY_ORIGIN_SECRET']},
    {type:'request.headers',op:'set',target:{key:'x-working-student-host'},args:'$host'},
    {type:'request.headers',op:'set',target:{key:'x-working-student-proto'},args:'https'}
  ]}]};
}
export async function build(env=process.env,root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')){
  const configuration=proxyConfiguration(env),output=path.join(root,'.vercel','output');
  await fs.mkdir(path.join(output,'static'),{recursive:true});await fs.writeFile(path.join(output,'config.json'),JSON.stringify(configuration,null,2));
  console.log('Vercel proxy build completed.');
}
export const pythonFiles=[
  'browser/pipeline.py','공시자료 웹/bridge.py','공시자료 웹/server_spreadsheets.py',
  ...['gas_sfims_pipeline.py','disclosure_layout.py','tabular_inputs.py','prepare_electricity_month.py','verify_electricity_summary.py','apply_electricity_month_xml.py','electricity_campus_rules.py','clear_electricity_month_color.py'].map(f=>'공시자료 정리 코드/'+f),
  '데이터 정리 코드/time_series_pipeline.py','데이터 정리 코드/bems_archive.py'
];
export async function buildBrowser(root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')){
  const output=path.join(root,'.vercel','output'),statics=path.join(output,'static');await fs.mkdir(statics,{recursive:true});
  let html=await fs.readFile(path.join(root,'공시자료 웹/public/index.html'),'utf8');
  html=html.replace('__LOCAL_TOKEN__','browser').replace('<script src="/series_settings.js" defer></script>','').replace('<script src="/app.js" defer>','<script src="/series_settings.js" defer></script><script src="/browser/entry.js" defer></script><script src="/app.js" defer>').replace('<strong id="environment-label">내 PC</strong>','<strong id="environment-label">내 브라우저</strong>');
  await fs.writeFile(path.join(statics,'index.html'),html);
  for(const file of ['app.js','time_series.js','series_settings.js','styles.css'])await fs.copyFile(path.join(root,'공시자료 웹/public',file),path.join(statics,file));
  for(const file of ['entry.js','client.mjs','store.mjs','worker.mjs','runtime.mjs']){await fs.mkdir(path.join(statics,'browser'),{recursive:true});await fs.copyFile(path.join(root,'browser',file),path.join(statics,'browser',file));}
  for(const file of pythonFiles){const destination=path.join(statics,'python',file);await fs.mkdir(path.dirname(destination),{recursive:true});await fs.copyFile(path.join(root,file),destination);}
  await fs.writeFile(path.join(statics,'python/manifest.json'),JSON.stringify(pythonFiles));
  const csp="default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net; worker-src 'self'; connect-src 'self' https://cdn.jsdelivr.net https://pypi.org https://files.pythonhosted.org; style-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'";
  await fs.writeFile(path.join(output,'config.json'),JSON.stringify({version:3,routes:[{src:'/(.*)',headers:{'Content-Security-Policy':csp,'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'},continue:true},{handle:'filesystem'},{src:'/',dest:'/index.html'},{src:'/.*',status:404}]}));
  console.log('Browser-only build completed. No calculation server required.');
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await (process.env.ENERGY_DEPLOYMENT_MODE==='server'?build():buildBrowser());
