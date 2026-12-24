// Temporary uploads and two replaceable templates. Job snapshots are independent.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

const roles=['sfims','summary'];
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const exists=file=>fs.access(file).then(()=>true,()=>false);
const fail=(text,status=400)=>Object.assign(new Error(text),{status});
export class InputFiles {
  constructor(data,state,persist,{ttl=24*3600000}={}){
    this.data=path.resolve(data);this.pendingRoot=path.join(this.data,'pending');this.templateRoot=path.join(this.data,'current-templates');
    this.state=state;this.persist=persist;this.ttl=ttl;this.pending=new Map();this.refs=new Map();this.saving=Promise.resolve();
  }
  async init(){await fs.mkdir(this.pendingRoot,{recursive:true});await fs.mkdir(this.templateRoot,{recursive:true});await this.sweep();}
  async removePendingDirectory(directory){
    const target=path.resolve(directory),root=await fs.realpath(this.pendingRoot);
    if(path.dirname(target)!==path.resolve(this.pendingRoot))throw Error('Unsafe upload cleanup target');
    let stat;try{stat=await fs.lstat(target);}catch(e){if(e.code==='ENOENT')return;throw e;}
    if(stat.isSymbolicLink()||path.dirname(await fs.realpath(target))!==root)throw Error('Unsafe upload cleanup link');
    await fs.rm(target,{recursive:true,force:true});
  }
  async discard(id){const a=this.pending.get(id);if(!a)return;a.retired=true;if(this.refs.get(a.path))return;await this.removePendingDirectory(path.dirname(a.path));this.pending.delete(id);}
  async sweep(){
    for(const [id,a] of this.pending)if(a.expiresAt<=Date.now()||a.retired)await this.discard(id);
    for(const name of await fs.readdir(this.pendingRoot)){
      if(!/^[a-f0-9-]{36}$/.test(name)||this.pending.has(name))continue;
      const dir=path.join(this.pendingRoot,name),stat=await fs.lstat(dir);
      if(Date.now()-stat.mtimeMs>this.ttl)await this.removePendingDirectory(dir);
    }
  }
  async upload(kind,name,bytes,replaces){
    const id=randomUUID(),dir=path.join(this.pendingRoot,id);await fs.mkdir(dir);
    const a={id,kind,name,path:path.join(dir,name),size:bytes.length,createdAt:new Date().toISOString(),source:'이번 작업 업로드',expiresAt:Date.now()+this.ttl};
    try{await fs.writeFile(a.path,bytes);}catch(e){await this.removePendingDirectory(dir);throw e;}
    this.pending.set(id,a);
    if(replaces&&this.pending.get(replaces)?.kind===kind)await this.discard(replaces);
    return a;
  }
  async acquire(id,kind,{claim=false}={}){
    const pending=this.pending.get(id);
    const a=pending??(roles.includes(kind)&&this.state.defaults[kind]===id?this.state.assets[id]:null);
    if(!a||a.kind!==kind||pending&&(pending.retired||pending.expiresAt<=Date.now()||pending.used||claim&&pending.claimed))throw fail(kind==='master'?'최신 통합시트를 이번 작업에 새로 업로드하세요.':`파일을 다시 선택하세요: ${kind}`);
    if(claim)pending.claimed=true;
    this.refs.set(a.path,(this.refs.get(a.path)??0)+1);let released=false;
    const lease={asset:a,release:async({consume=false}={})=>{
      if(released)return;released=true;
      this.refs.set(a.path,Math.max(0,(this.refs.get(a.path)??1)-1));
      if(pending){if(claim)pending.claimed=false;if(consume){pending.used=true;pending.retired=true;}if(pending.retired)await this.discard(id);}
      else await this.cleanTemplate(a.path);
    }};
    try{if(!await exists(a.path))throw fail(`파일이 없습니다. 다시 선택하세요: ${kind}`);return lease;}catch(e){await lease.release();throw e;}
  }
  async cleanTemplate(file){
    const relative=path.relative(this.templateRoot,file);
    if(!/^(sfims|summary)[\\/][a-f0-9]{64}\.xlsx$/.test(relative)||this.refs.get(file))return;
    if(roles.some(role=>this.state.assets[this.state.defaults[role]]?.path===file))return;
    const stat=await fs.lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;});if(!stat)return;
    if(stat.isSymbolicLink())throw Error('Unsafe template cleanup link');
    const root=await fs.realpath(this.templateRoot),target=await fs.realpath(file);
    if(path.dirname(path.dirname(target))!==root)throw Error('Unsafe template cleanup target');
    await fs.unlink(target);
  }
  updateTemplates(input){const run=()=>this.saveTemplates(input);const task=this.saving.catch(()=>{}).then(run);this.saving=task;return task;}
  async saveTemplates(input){
    if(Object.keys(input).some(role=>!roles.includes(role)))throw fail('양식은 SFIMS와 전력사용량정리만 저장합니다. 통합시트는 매번 업로드하세요.');
    const entries=Object.entries(input).filter(([role,id])=>id&&id!==this.state.defaults[role]),leases=[],prepared=[],created=[];
    const before={assets:{...this.state.assets},defaults:{...this.state.defaults},revision:this.state.revision};
    try{
      for(const [role,id] of entries)leases.push([role,await this.acquire(id,role)]);
      for(const [role,lease] of leases){
        const a=lease.asset,bytes=await fs.readFile(a.path),sha=digest(bytes),dir=path.join(this.templateRoot,role),target=path.join(dir,sha+'.xlsx');await fs.mkdir(dir,{recursive:true});
        if(!await exists(target)){const temporary=path.join(dir,randomUUID()+'.tmp');try{await fs.writeFile(temporary,bytes,{flush:true});await fs.rename(temporary,target);created.push(target);}finally{await fs.unlink(temporary).catch(e=>{if(e.code!=='ENOENT')throw e;});}}
        else if(digest(await fs.readFile(target))!==sha)throw Error('저장된 양식이 변경됐습니다. 양식을 다시 확인하세요.');
        prepared.push([role,{...a,id:`template-${role}-${sha}`,path:target,source:'현재 양식',available:true}]);
      }
      let changed=false;
      for(const [role,a] of prepared){const previous=this.state.assets[this.state.defaults[role]];if(previous?.path!==a.path||previous?.name!==a.name)changed=true;this.state.assets[a.id]=a;this.state.defaults[role]=a.id;}
      if(changed)this.state.revision++;
      await this.persist();
    }catch(e){this.state.assets=before.assets;this.state.defaults=before.defaults;this.state.revision=before.revision;for(const file of created)await this.cleanTemplate(file);throw e;}
    finally{for(const [,lease] of leases)await lease.release();}
    for(const [role,lease] of leases){if(this.pending.has(lease.asset.id))await this.discard(lease.asset.id);const old=before.assets[before.defaults[role]];if(old)await this.cleanTemplate(old.path);}
    // The registry exposes and keeps only the current entry for newly managed templates.
    for(const [id,a] of Object.entries(this.state.assets))if(id.startsWith('template-')&&!roles.some(role=>this.state.defaults[role]===id))delete this.state.assets[id];
    await this.persist();return this.current();
  }
  current(){return {defaults:Object.fromEntries(roles.map(role=>[role,this.state.defaults[role]??''])),revision:this.state.revision,assets:roles.map(role=>this.state.assets[this.state.defaults[role]]).filter(Boolean)};}
}
