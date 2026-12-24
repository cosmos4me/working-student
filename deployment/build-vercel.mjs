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
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await build();
