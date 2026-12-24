// Keep selected baseline files independent of moves in the user's source folders.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
const exists=file=>fs.access(file).then(()=>true,()=>false);
const digest=async file=>createHash('sha256').update(await fs.readFile(file)).digest('hex');
const inside=(file,root)=>{const relative=path.relative(path.resolve(root),path.resolve(file));return relative===''||(!relative.startsWith('..')&&!path.isAbsolute(relative));};
const inFlight=new Map();

export async function preserveBaseline(asset,role,data){
  if(!asset)return asset;
  const key=[path.resolve(data),role,asset.id].join('\0');
  if(inFlight.has(key))return inFlight.get(key);
  const task=preserve(asset,role,data).finally(()=>inFlight.delete(key));inFlight.set(key,task);return task;
}

async function preserve(asset,role,data){
  if(!asset)return asset;
  if(inside(asset.path,data)&&await exists(asset.path))return asset;
  const dir=path.join(data,'baselines',asset.id),target=path.join(dir,path.basename(asset.name));
  let source=await exists(asset.path)?asset.path:null,recovered=false;
  if(!source&&await exists(target))source=target;
  if(!source){
    const candidates=new Map();
    for(const id of await fs.readdir(path.join(data,'jobs')).catch(()=>[])){
      try{
        const job=JSON.parse(await fs.readFile(path.join(data,'jobs',id,'job.json'),'utf8'));
        const file=job.config?.inputs?.[role];
        if(job.status!=='done'||!job.verification?.verified||!file||path.basename(file)!==path.basename(asset.name)||!await exists(file))continue;
        candidates.set(await digest(file),file);
      }catch{}
    }
    // More than one historical version is ambiguous; require an explicit choice.
    if(candidates.size===1){source=[...candidates.values()][0];recovered=true;}
  }
  if(!source)return {...asset,available:false};
  await fs.mkdir(dir,{recursive:true});
  if(path.resolve(source)!==path.resolve(target)){
    const expected=await digest(source),temporary=target+'.'+randomUUID()+'.tmp';
    try{
      await fs.copyFile(source,temporary);
      if(await digest(temporary)!==expected||await digest(source)!==expected)throw Error('기준 파일이 복사 중 변경됐습니다. 다시 선택해주세요.');
      try{await fs.rename(temporary,target);}catch(e){
        if(!['EPERM','EEXIST'].includes(e.code)||!await exists(target)||await digest(target)!==expected)throw e;
      }
    }finally{await fs.unlink(temporary).catch(e=>{if(e.code!=='ENOENT')throw e;});}
  }
  return {...asset,path:target,originalPath:asset.originalPath??asset.path,available:true,source:recovered?'검증된 동일 사본에서 복구':'등록한 기준 파일 사본'};
}
