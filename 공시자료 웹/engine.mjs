import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';

export const appRoot=path.dirname(fileURLToPath(import.meta.url));
export const workspace=path.dirname(appRoot);
const scripts=path.join(workspace,'공시자료 정리 코드');
const bundledPython=path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe');
function resolvePython(){
  if(process.env.ENERGY_PYTHON)return process.env.ENERGY_PYTHON;
  if(existsSync(bundledPython))return bundledPython;
  for(const command of ['python3','python'])try{return execFileSync(command,['-c','import sys; print(sys.executable)'],{encoding:'utf8',windowsHide:true,timeout:5000}).trim();}catch{}
  return 'python3';
}
export const python=resolvePython();
export const spreadsheetEngine=process.env.ENERGY_SPREADSHEET_ENGINE??(existsSync(path.join(workspace,'node_modules/@oai/artifact-tool'))?'artifact':'portable');
if(!['artifact','portable'].includes(spreadsheetEngine))throw Error('Unsupported spreadsheet engine');
function spreadsheet(action,...args){
  if(spreadsheetEngine==='portable')return [python,[path.join(appRoot,'server_spreadsheets.py'),action,...args]];
  if(action==='electricity')return [process.execPath,[path.join(scripts,'write_electricity_summary.mjs'),...args]];
  if(action==='review')return [process.execPath,[path.join(appRoot,'report.mjs'),...args]];
  return [process.execPath,[path.join(scripts,'verify_gas_sfims.mjs'),...args,...(action==='gas-after'?['--after']:[])]];
}
export const hash=async file=>createHash('sha256').update(await fs.readFile(file)).digest('hex');
export function validateInput(input) {
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('요청 형식이 올바르지 않습니다.');
  if(!['gas','electricity','both'].includes(input.mode))throw new Error('가스+전기, 가스만 또는 전기만을 선택하세요.');
  const year=Number(input.year);
  if(!Number.isInteger(year)||year<2000||year>2100)throw new Error('사용연도는 2000~2100년으로 선택하세요.');
  if(!Number.isInteger(Number(input.month)) || Number(input.month)<2 || Number(input.month)>12)throw new Error('현재 자동화는 2~12월을 지원합니다. 1월은 전년도 기준 확인이 필요합니다.');
  const sourceMonth=Number(input.sourceMonth??input.month);
  if(!Number.isInteger(sourceMonth)||sourceMonth<2||sourceMonth>12)throw new Error('원본 열의 월은 2~12월로 지정하세요.');
  function readings(values){
  const manual={};
  if(values!==undefined&&(!values||typeof values!=='object'||Array.isArray(values)))throw new Error('별도 수령값 형식이 올바르지 않습니다.');
  for(const [key,value] of Object.entries(values??{})) {
    if(!['43_2','56_1','303'].includes(key))throw new Error('허용되지 않은 별도 수령 동번호입니다.');
    if(String(value).trim()==='')continue;
    if(!/^\d{1,12}(?:\.\d{1,9})?$/.test(String(value).trim()))throw new Error('별도 수령값은 0 이상의 숫자로 입력하세요.');
    manual[key]=String(value).trim();
  }
  return manual;
  }
  let manual;
  if(input.mode==='both'){
    const values=input.manual??{};
    if(!values||typeof values!=='object'||Array.isArray(values)||Object.keys(values).some(k=>!['gas','electricity'].includes(k)))throw new Error('가스와 전기 별도 수령값을 구분해서 입력하세요.');
    manual={gas:readings(values.gas),electricity:readings(values.electricity)};
  }else manual=readings(input.manual);
  return {...input,year,month:Number(input.month),sourceMonth,manual};
}
export async function run(command,args,job,progress,timeoutMs=360000) {
  await progress(job.step,job.progress);
  return new Promise((resolve,reject)=>{
    const child=spawn(command,args,{cwd:workspace,windowsHide:true,env:{...process.env,PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1'}});
    let output='';let settled=false;
    const timer=setTimeout(()=>{child.kill();},timeoutMs);
    const collect=data=>{const text=data.toString('utf8');output=(output+text).slice(-2000000);job.log=(job.log+text).slice(-12000);};
    child.stdout.on('data',collect);child.stderr.on('data',collect);
    child.on('error',error=>{clearTimeout(timer);settled=true;reject(error)});
    child.on('close',(code,signal)=>{clearTimeout(timer);if(settled)return;code===0?resolve(output):reject(new Error(`실행 단계 실패 (${code??signal})\n${output.slice(-6000)}`))});
  });
}
export async function locatePeriod(master,mode,year,month) {
  if(mode==='both'){
    const [gas,electricity]=await Promise.all([locatePeriod(master,'gas',year,month),locatePeriod(master,'electricity',year,month)]);
    return {valid:gas.valid&&electricity.valid,gas,electricity,projected:gas.projected||electricity.projected,error:!gas.valid?`가스: ${gas.error}`:!electricity.valid?`전기: ${electricity.error}`:undefined};
  }
  const task={step:'연도·월 헤더 확인',progress:0,log:''};
  const output=await run(python,[path.join(appRoot,'bridge.py'),'layout','--master',master,'--mode',mode,'--year',String(year),'--month',String(month)],task,async()=>{},30000);
  return JSON.parse(output);
}
const py=(script,...args)=>[path.join(scripts,script),...args];
async function step(job,progress,label,pct,command,args) {job.step=label;job.progress=pct;return run(command,args,job,progress);}
async function bridge(action,c,job,progress) {return run(python,[path.join(appRoot,'bridge.py'),action,c.configPath],job,progress);}
export async function plan(job,progress) {
  if(job.config.mode==='both')return planBoth(job,progress);
  const c=job.config;
  await step(job,progress,'입력 형식과 엑셀 구조 확인',8,python,[path.join(appRoot,'bridge.py'),'validate',c.configPath]);
  if(c.mode==='gas') {
    await bridge('manual',c,job,progress);
    const args=['--source',c.inputs.gas,'--distribution',c.inputs.sfims,'--integrated',c.outputMaster,'--year',String(c.year),'--source-month',String(c.sourceMonth),'--month',String(c.month),'--workdir',c.work];
    await step(job,progress,'동별 합산 · SFIMS 분배 · 전월 재현',24,python,py('gas_sfims_pipeline.py',...args));
    await step(job,progress,'독립 계산 엔진과 SFIMS 결과 대조',52,...spreadsheet('gas',c.work));
  } else {
    const prep=['--csv-input',c.inputs.csv,'--reference-input',c.inputs.summary,'--boundary-input',c.inputs.boundary,'--year',String(c.year),'--month',String(c.month),'--json-output',c.calculation,'--xls-deps',path.join(workspace,'pydeps')];
    await step(job,progress,'해당 월 CSV · 조직경계 원본 계산',20,python,py('prepare_electricity_month.py',...prep));
    await bridge('manual',c,job,progress);
    await step(job,progress,'당월 전력사용량정리 작성',40,...spreadsheet('electricity',c.inputs.summary,c.calculation,c.summaryOutput));
    await step(job,progress,'J열 219개 · 원본합계 · 양식 보존 검증',58,python,py('verify_electricity_summary.py',c.inputs.summary,c.calculation,c.summaryOutput));
    const args=[c.summaryOutput,c.outputMaster,'--year',String(c.year),'--month',String(c.month),'--boundary-input',c.inputs.boundary,'--xls-deps',path.join(workspace,'pydeps')];
    await step(job,progress,'연건 228~233행 포함 통합 연결 검토',68,python,py('apply_electricity_month_xml.py',...args));
  }
  await step(job,progress,'전년 동기 · 전월 누락과 증감률 분석',78,python,[path.join(appRoot,'bridge.py'),'review',c.configPath]);
  job.report=JSON.parse(await fs.readFile(path.join(c.work,'review.json'),'utf8'));
  if(!c.skipReview)await step(job,progress,'검토용 엑셀 생성',88,...spreadsheet('review',c.work));
  job.readyHashes={master:await hash(c.outputMaster)};
  if(c.summaryOutput)job.readyHashes.summary=await hash(c.summaryOutput);
  job.step='계산 완료 · 검토 후 결과를 생성하세요';job.progress=100;
}
export async function apply(job,progress) {
  if(job.config.mode==='both')return applyBoth(job,progress);
  const c=job.config;
  if(await hash(c.outputMaster)!==job.readyHashes.master)throw new Error('검토 이후 작업 파일이 변경됐습니다. 새 작업으로 다시 검토하세요.');
  if(c.summaryOutput && await hash(c.summaryOutput)!==job.readyHashes.summary)throw new Error('검토 이후 전력사용량정리 파일이 변경됐습니다.');
  if(c.mode==='gas') {
    await step(job,progress,'검증한 SFIMS 결과를 지정 월에 반영',30,python,py('gas_sfims_pipeline.py','--source',c.inputs.gas,'--distribution',c.inputs.sfims,'--integrated',c.outputMaster,'--year',String(c.year),'--source-month',String(c.sourceMonth),'--month',String(c.month),'--workdir',c.work,'--apply'));
    await step(job,progress,'저장된 가스 시트 값 재확인',65,...spreadsheet('gas-after',c.work));
  } else {
    await step(job,progress,'전기 해당 월과 연건 구간 반영',45,python,py('apply_electricity_month_xml.py',c.summaryOutput,c.outputMaster,'--year',String(c.year),'--month',String(c.month),'--boundary-input',c.inputs.boundary,'--xls-deps',path.join(workspace,'pydeps'),'--apply'));
  }
  await step(job,progress,'다른 월 · 다른 시트 보존 검증',90,python,[path.join(appRoot,'bridge.py'),'verify',c.configPath]);
  job.verification=JSON.parse(await fs.readFile(path.join(c.work,'scope_verification.json'),'utf8'));
  job.finalHashes={master:await hash(c.outputMaster)};
  if(c.summaryOutput)job.finalHashes.summary=await hash(c.summaryOutput);
  job.step='결과 생성 완료';job.progress=100;
}
export async function verifyFinalFiles(job){
  if(!job.finalHashes){
    await run(python,[path.join(appRoot,'bridge.py'),job.config.mode==='both'?'verify-combined':'verify',job.config.configPath],job,async()=>{});
    job.finalHashes={master:await hash(job.config.outputMaster)};
    if(job.config.summaryOutput)job.finalHashes.summary=await hash(job.config.summaryOutput);
  }
  for(const [key,file] of [['master',job.config.outputMaster],['summary',job.config.summaryOutput]]){
    if(!file)continue;
    let actual;try{actual=await hash(file);}catch(e){if(e.code==='ENOENT')throw new Error('결과 파일이 없습니다. 해당 작업을 다시 계산하세요.');throw e;}
    if(actual!==job.finalHashes[key])throw new Error('검증 이후 결과 파일이 변경됐습니다. 새 작업으로 다시 계산하세요.');
  }
}

async function childJob(parent,mode,inputs,outputMaster){
  const work=path.join(parent.config.work,mode);await fs.mkdir(work,{recursive:true});
  const config={...parent.config,mode,inputs,work,outputMaster,manual:parent.config.manual[mode],summaryOutput:mode==='electricity'?parent.config.summaryOutput:null,calculation:path.join(work,'calculation.json'),configPath:path.join(work,'config.json'),skipReview:true};
  delete config.children;
  await fs.copyFile(inputs.master,outputMaster);await fs.writeFile(config.configPath,JSON.stringify(config,null,2));
  return {config,step:'대기',progress:0,log:''};
}
function relay(parent,child,label,start,end,progress){
  return async(step,pct)=>{parent.step=`${label}: ${step}`;parent.progress=Math.round(start+(end-start)*pct/100);parent.log=child.log;await progress(parent.step,parent.progress);};
}
async function planBoth(job,progress){
  const c=job.config,inputs=c.inputs;
  const gas=await childJob(job,'gas',{master:inputs.master,sfims:inputs.sfims,gas:inputs.gas},path.join(c.work,'gas-stage.xlsx'));
  job.children={gas};
  try{
    await plan(gas,relay(job,gas,'가스 계산',0,37,progress));
    // Only the private intermediate copy is written before combined review.
    await apply(gas,relay(job,gas,'가스 연결 검증',37,52,progress));
  }catch(e){throw new Error(`가스 처리 중 중단됐습니다. 최종 통합본은 생성되지 않았습니다.\n${e.message}`);}
  const electricity=await childJob(job,'electricity',{master:gas.config.outputMaster,summary:inputs.summary,csv:inputs.csv,boundary:inputs.boundary},c.outputMaster);
  job.children.electricity=electricity;
  c.children={gas:gas.config.configPath,electricity:electricity.config.configPath};
  await fs.writeFile(c.configPath,JSON.stringify(c,null,2));
  try{await plan(electricity,relay(job,electricity,'전기 계산',52,94,progress));}
  catch(e){throw new Error(`전기 처리 중 중단됐습니다. 가스만 반영한 중간 파일은 최종 결과로 제공하지 않습니다.\n${e.message}`);}
  job.report={combined:true,year:c.year,month:c.month,mode:'both',gas:gas.report,electricity:electricity.report,
    layout:{valid:true,gas:gas.report.layout,electricity:electricity.report.layout},
    pending:[...gas.report.pending.map(r=>({...r,energy:'gas'})),...electricity.report.pending.map(r=>({...r,energy:'electricity'}))]};
  await fs.writeFile(path.join(c.work,'review.json'),JSON.stringify(job.report,null,2));
  await step(job,progress,'가스와 전기 검토 엑셀 생성',96,...spreadsheet('review',c.work));
  job.readyHashes={master:await hash(c.outputMaster),summary:await hash(c.summaryOutput),gasStage:await hash(gas.config.outputMaster)};
  job.step='가스와 전기 계산 완료 · 함께 검토해주세요';job.progress=100;
}
async function applyBoth(job,progress){
  const c=job.config,electricity=job.children.electricity,gas=job.children.gas;
  if(await hash(c.outputMaster)!==job.readyHashes.master||await hash(c.summaryOutput)!==job.readyHashes.summary||await hash(gas.config.outputMaster)!==job.readyHashes.gasStage)throw new Error('검토 후 작업 사본이 변경됐습니다. 가스와 전기를 다시 계산하세요.');
  await apply(electricity,relay(job,electricity,'전기 연결 검증',0,88,progress));
  await step(job,progress,'두 에너지와 다른 월 보존 최종 확인',94,python,[path.join(appRoot,'bridge.py'),'verify-combined',c.configPath]);
  job.verification=JSON.parse(await fs.readFile(path.join(c.work,'scope_verification.json'),'utf8'));
  job.finalHashes={master:await hash(c.outputMaster),summary:await hash(c.summaryOutput)};
  job.step='가스와 전기를 반영한 통합본 생성 완료';job.progress=100;
}
