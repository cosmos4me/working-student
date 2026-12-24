const $=selector=>document.querySelector(selector);
const token=$('meta[name="local-token"]').content;
const S={mode:'both',reviewMode:'gas',year:2026,month:11,uploads:{},templateDraft:{},uploadSeq:{},loading:new Set(),boot:null,job:null,poll:null,confirm:null,layout:null,layoutKey:null,layoutTimer:null,viewVersion:0,submitting:false,confirming:false,historySeq:0,savingSettings:false};
const energyLabel=mode=>({gas:'도시가스',electricity:'전기',both:'가스 + 전기'}[mode]);
const selectedReport=()=>S.job?.report?.combined?S.job.report[S.reviewMode]:S.job?.report;
function layoutLabel(layout,mode=S.mode){return mode==='both'?`가스 ${layout.gas.targetColumn}열 / 전기 ${layout.electricity.targetColumn}열`:`${mode==='gas'?'가스':'전기'} ${layout.targetColumn}열`;}
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=value=>value===null||value===undefined?'—':Number(value).toLocaleString('ko-KR',{maximumFractionDigits:3});
const rate=value=>value===null||value===undefined?'n.a.':`${value>0?'+':''}${(value*100).toFixed(1)}%`;
const icon=name=>`<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
let toastTimer;
function toast(message){$('#toast').textContent=message;$('#toast').classList.remove('hidden');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').classList.add('hidden'),4500);}
async function api(url,body,method=body===undefined?'GET':'POST'){
  const options={method,headers:{'X-Local-Token':token}};
  if(body!==undefined){options.headers['Content-Type']='application/json';options.body=JSON.stringify(body);}
  const response=await fetch(url,options);const value=await response.json();
  if(response.status===401&&value.loginRequired){window.location.assign('/login');throw new Error('다시 로그인하세요.');}
  if(!response.ok)throw Object.assign(new Error(value.error??'요청에 실패했습니다.'),{status:response.status});return value;
}
async function refreshLayout(key,master,mode,year,month){
  try{const result=await api(`/api/layout?master=${encodeURIComponent(master)}&mode=${mode}&year=${year}&month=${month}`);if(S.layoutKey!==key)return;S.layout=result;}
  catch(e){if(S.layoutKey!==key)return;S.layout={valid:false,error:e.message};}
  updateContext();
}
function invalidate(){
  S.viewVersion++;
  if(S.job){clearTimeout(S.poll);S.job=null;$('#progress-card').classList.add('hidden');$('#result-card').classList.add('hidden');$('#error-card').classList.add('hidden');}
  updateContext();
}
function updateContext(){
  const gas=S.mode!=='electricity',electricity=S.mode!=='gas';const m=Number($('#month').value);S.month=m;S.year=Number($('#year').value);
  $('#context-mode').textContent=energyLabel(S.mode);$('#context-month').textContent=`${S.year}년 ${m}월`;
  const writingDate=new Date(Date.UTC(S.year,m,1));
  $('#period-explanation').textContent=electricity?`${S.year}년 ${m}월 사용량 → 통합시트 ${m}월 / 전력사용량정리 ${writingDate.getUTCFullYear()}년 ${writingDate.getUTCMonth()+1}월판`:`${S.year}년 ${m}월 사용량을 통합시트의 같은 월에 반영합니다.`;
  const master=S.uploads.master?.id;
  const layoutKey=[master,S.mode,S.year,m].join(':');
  if(S.layoutKey!==layoutKey){S.layoutKey=layoutKey;S.layout=null;clearTimeout(S.layoutTimer);if(master&&m&&S.year)S.layoutTimer=setTimeout(()=>refreshLayout(layoutKey,master,S.mode,S.year,m),180);}
  const shownLayout=S.job?.report?.layout?{...S.job.report.layout,valid:true}:S.layout;
  $('#context-column').textContent=shownLayout?.valid?`${layoutLabel(shownLayout)}${shownLayout.projected?' · 확장 예정':''}`:shownLayout?.error?'위치 확인 필요':master?'헤더 확인 중':'기준 파일 필요';
  $('#new-file-count').textContent=`새 자료 ${S.mode==='both'?3:gas?1:2}개`;
  $('#rule-title').textContent=S.mode==='both'?'SFIMS 분배 + 전력 정리 검증':gas?'SFIMS 분배 필수':'정리 파일 검증 후 반영';
  $('#rule-text').textContent=S.mode==='both'?'가스는 분배표를 거치고, 전기는 J열과 연건 구간을 검증해 통합본 하나로 만듭니다.':gas?'원본 합계를 그대로 넣지 않고, 기준표의 분배 수식을 거칩니다.':'전력사용량정리 J열과 합계를 먼저 검증하고 연건 구간도 함께 반영합니다.';
  $('.source-month-row').classList.toggle('hidden',!gas);
  $('#gas-manual').classList.toggle('hidden',!gas);$('#electricity-manual').classList.toggle('hidden',!electricity);
  const required=S.mode==='both'?['gas','csv','boundary']:gas?['gas']:['csv','boundary'];
  const baselines=[...(gas?['sfims']:[]),...(electricity?['summary']:[])];
  const baseReady=baselines.every(kind=>{const a=S.boot?.assets.find(a=>a.id===S.boot.defaults[kind]);return !!a&&a.available!==false;});
  const busy=S.submitting||S.savingSettings||['queued','running','applying'].includes(S.job?.status);
  const unsaved=Object.keys(S.templateDraft).length>0;
  const ready=!busy&&!!master&&required.every(k=>S.uploads[k])&&baseReady&&!unsaved&&S.loading.size===0&&S.boot?.runtime.python&&S.boot?.runtime.artifact&&S.layout?.valid;
  $('#calculate').disabled=!ready;
  $('#form-hint').textContent=S.loading.size?'파일을 복사하고 있습니다.':!master?'최신 통합시트를 이번 작업에 새로 업로드하세요.':unsaved?'선택한 양식을 저장해주세요.':!baseReady?'계산 양식을 먼저 설정해주세요.':S.layout?.error?S.layout.error:!S.layout?'연도·월 헤더에서 반영 위치를 확인하고 있습니다.':S.layout.projected?`${S.year}년 영역을 기존 양식으로 확장합니다. ${layoutLabel(S.layout)}에 반영할 원본을 선택하세요.`:ready?`${S.year}년 ${m}월 · ${layoutLabel(S.layout)}에 반영할 준비가 됐습니다.`:'처리할 항목의 원본 파일을 모두 선택해주세요.';
  $('#baseline-name').textContent=S.uploads.master?.name??S.job?.inputMasterName??'매번 최신 파일을 선택하세요';
  for(const kind of ['sfims','summary']){const a=S.boot?.assets.find(a=>a.id===S.boot.defaults[kind]);$(`#current-${kind}`).textContent=a?.available===false?'다시 등록 필요':a?.name??'등록 필요';}
  if(S.boot&&(!S.boot.runtime.python||!S.boot.runtime.artifact))$('#form-hint').textContent='계산 실행 환경이 준비되지 않았습니다. 실행 안내를 확인해주세요.';
}
function clearManual(){for(const input of document.querySelectorAll('.manual-grid input'))input.value='';}
function mode(value){S.mode=value;for(const b of document.querySelectorAll('[data-mode]')){const active=b.dataset.mode===value;b.classList.toggle('active',active);b.setAttribute('aria-selected',String(active));}$('#gas-fields').classList.toggle('hidden',value==='electricity');$('#electricity-fields').classList.toggle('hidden',value==='gas');invalidate();}
function view(which){for(const key of ['home','work','history','ebvs','bems'])$(`#${key}-view`).classList.toggle('hidden',which!==key);for(const b of document.querySelectorAll('[data-view]'))b.classList.toggle('active',b.dataset.view===which);if(which==='history')history();}
async function upload(kind,file){
  if(!file)return null;
  const sequence=(S.uploadSeq[kind]??0)+1;S.uploadSeq[kind]=sequence;
  const source=['master','gas','csv','boundary'].includes(kind);
  const previous=source?S.uploads[kind]:S.templateDraft[kind];
  S.loading.add(kind);
  if(source){delete S.uploads[kind];const node=$(`#${kind}-file-state`);node.textContent='파일을 확인하고 있습니다.';node.classList.remove('selected');invalidate();}
  else{delete S.templateDraft[kind];$(`#setting-${kind}-name`).textContent='새 양식을 확인하고 있습니다.';}
  updateContext();
  try{
    if(file.size>32*1024*1024)throw new Error('파일당 32MB 이하로 선택하세요.');
    const data=new FormData();data.append('file',file);
    const r=await fetch(`/api/upload?kind=${kind}${previous?`&replaces=${encodeURIComponent(previous.id)}`:''}`,{method:'POST',headers:{'X-Local-Token':token},body:data});const value=await r.json();if(!r.ok)throw new Error(value.error);
    if(S.uploadSeq[kind]!==sequence){api(`/api/uploads/${value.id}`,undefined,'DELETE').catch(()=>{});return null;}
    if(source){S.uploads[kind]=value;const node=$(`#${kind}-file-state`);node.textContent=`${value.name} · ${(value.size/1024).toFixed(0)} KB${value.format?` · ${value.format==='text'?'CSV/TSV':value.format.toUpperCase()} 인식`:''}`;node.classList.add('selected');invalidate();}
    else{S.templateDraft[kind]=value;$(`#setting-${kind}-name`).textContent=value.name+' · 저장 대기';}
    return value;
  }catch(e){
    if(S.uploadSeq[kind]!==sequence)return null;
    if(source)$(`#${kind}-file-state`).textContent='파일을 선택하지 못했습니다. 다시 선택해주세요.';
    else $(`#setting-${kind}-name`).textContent='파일을 선택하지 못했습니다. 저장된 현재 양식을 유지합니다.';
    if(previous)api(`/api/uploads/${previous.id}`,undefined,'DELETE').catch(()=>{});
    throw e;
  }finally{if(S.uploadSeq[kind]===sequence){S.loading.delete(kind);updateContext();}}
}
async function uploadInput(input,file){try{await upload(input.dataset.upload,file??input.files[0]);}catch(e){toast(e.message);}}
for(const input of document.querySelectorAll('[data-upload]')){
  input.addEventListener('change',()=>uploadInput(input));const zone=input.closest('.dropzone');
  zone.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();input.click();}});
  for(const name of ['dragenter','dragover'])zone.addEventListener(name,e=>{e.preventDefault();zone.classList.add('dragover');});
  for(const name of ['dragleave','drop'])zone.addEventListener(name,e=>{e.preventDefault();zone.classList.remove('dragover');});
  zone.addEventListener('drop',e=>{if(e.dataTransfer.files.length!==1){toast('한 칸에 파일 하나를 선택하세요.');return;}uploadInput(input,e.dataTransfer.files[0]);});
}
for(const button of document.querySelectorAll('[data-mode]'))button.addEventListener('click',()=>mode(button.dataset.mode));
for(const button of document.querySelectorAll('[data-view]'))button.addEventListener('click',()=>{S.viewVersion++;view(button.dataset.view);});
for(const select of [$('#month'),$('#source-month')])for(let i=2;i<=12;i++)select.add(new Option(`${i}월`,String(i)));
for(let year=2015;year<=2100;year++)$('#year').add(new Option(`${year}년`,String(year)));
$('#year').addEventListener('change',()=>{clearManual();invalidate();});
$('#month').addEventListener('change',()=>{$('#source-month').value=$('#month').value;clearManual();invalidate();});
$('#source-month').addEventListener('change',invalidate);
for(const input of document.querySelectorAll('.manual-grid input'))input.addEventListener('input',invalidate);

async function settings(){
  if(S.savingSettings){toast('기준 파일을 저장하고 있습니다. 잠시 기다려주세요.');return;}
  const labels={sfims:'가스 SFIMS 분배표',summary:'전력사용량정리 양식'};
  $('#settings-fields').innerHTML=Object.entries(labels).map(([kind,label])=>{const a=S.templateDraft[kind]??S.boot.assets.find(a=>a.id===S.boot.defaults[kind]);return `<div class="setting-field"><label>${label}</label><p id="setting-${kind}-name">${esc(a?.name??'등록된 양식 없음')}${S.templateDraft[kind]?' · 저장 대기':''}</p><label class="button secondary template-file-picker">파일 교체<input type="file" accept=".xlsx" data-setting-upload="${kind}" aria-label="${label} 교체"></label></div>`;}).join('');
  for(const input of document.querySelectorAll('[data-setting-upload]'))input.addEventListener('change',async()=>{try{if(await upload(input.dataset.settingUpload,input.files[0]))toast('양식 저장을 누르면 현재 파일을 교체합니다.');}catch(e){toast(e.message);}});
  $('#settings-dialog').showModal();
}
$('#logout').addEventListener('click',async()=>{try{await api('/api/logout',{});window.location.assign('/login');}catch(e){toast(e.message);}});
$('#open-settings').addEventListener('click',settings);$('#edit-baseline').addEventListener('click',settings);
$('#replace-sfims').addEventListener('click',settings);$('#replace-summary').addEventListener('click',settings);
async function saveSettings(){
  if(S.savingSettings)return;
  if(['master','sfims','summary'].some(kind=>S.loading.has(kind))){toast('기준 파일 복사가 끝난 뒤 저장해주세요.');return;}
  S.savingSettings=true;$('#save-settings').disabled=true;
  const fields=[...document.querySelectorAll('[data-setting-upload]')];for(const field of fields)field.disabled=true;
  try{const body=Object.fromEntries(Object.entries(S.templateDraft).map(([kind,a])=>[kind,a.id]));const value=await api('/api/settings',body);Object.assign(S.boot,value);S.templateDraft={};$('#settings-dialog').close();invalidate();toast('현재 양식을 저장했습니다. 종류별 1개만 유지합니다.');}catch(e){toast(e.message);}finally{S.savingSettings=false;$('#save-settings').disabled=false;for(const field of fields)field.disabled=false;updateContext();}
}
$('#save-settings').addEventListener('click',saveSettings);
async function startCalculation(){
  if(S.submitting||$('#calculate').disabled)return;
  const version=S.viewVersion;S.submitting=true;updateContext();
  const readings=prefix=>Object.fromEntries(['43_2','56_1','303'].map(key=>[key,$(`#manual-${prefix}${key}`).value.trim()]));
  const manual=S.mode==='both'?{gas:readings(''),electricity:readings('electricity-')}:readings(S.mode==='gas'?'':'electricity-');
  const body={mode:S.mode,year:S.year,month:S.month,sourceMonth:S.mode!=='electricity'?Number($('#source-month').value):S.month,manual,...Object.fromEntries(Object.entries(S.uploads).map(([k,a])=>[k,a.id]))};
  try{const job=await api('/api/jobs',body);if(S.uploads.master?.id===body.master){delete S.uploads.master;$('#master-file-state').textContent='이번 작업에 사용했습니다. 다음 작업은 최신 통합시트를 다시 선택하세요.';$('#master-file-state').classList.remove('selected');for(const input of document.querySelectorAll('[data-upload="master"]'))input.value='';}if(S.viewVersion!==version){toast('이전 선택으로 시작한 계산은 실행 기록에서 확인할 수 있습니다.');return;}openJob(job);poll(job.id);}catch(e){toast(e.message);}finally{S.submitting=false;updateContext();}
}
$('#calculate').addEventListener('click',startCalculation);
function progress(job){
  const running=['queued','running','applying'].includes(job.status);
  $('#progress-card').classList.toggle('hidden',!running);$('#progress-title').textContent=job.status==='applying'?'결과 파일을 만들고 있습니다':'원본을 계산하고 검증하고 있습니다';
  $('#progress').value=job.progress;$('#progress-percent').textContent=`${job.progress}%`;$('#progress-text').textContent=job.step;
  $('#calculate').disabled=running;
  $('#step-input').className=running||['ready','done'].includes(job.status)?'complete':'current';
  $('#step-review').className=job.status==='done'?'complete':['ready','running','queued'].includes(job.status)?'current':'';
  $('#step-result').className=['done','applying'].includes(job.status)?'current':'';
}
function openJob(job){
  S.job=job;view('work');progress(job);
  const valid=['ready','done'].includes(job.status);$('#result-card').classList.toggle('hidden',!valid);$('#error-card').classList.toggle('hidden',job.status!=='error');
  if(job.status==='error'){$('#error-text').textContent=friendly(job.error);$('#error-log').textContent=job.error+'\n'+job.log;updateContext();return;}
  if(!valid)return;
  const r=selectedReport();$('#result-title').textContent=job.status==='done'?'결과 파일이 준비됐습니다':'계산 결과를 확인해주세요';$('#result-subtitle').textContent=r.mapping;
  $('#combined-summary').classList.toggle('hidden',!job.report.combined);$('#review-energy-tabs').classList.toggle('hidden',!job.report.combined);
  if(job.report.combined){$('#combined-gas-total').textContent=num(job.report.gas.totals.total);$('#combined-electricity-total').textContent=num(job.report.electricity.totals.total);}
  for(const b of document.querySelectorAll('[data-review-energy]')){const active=b.dataset.reviewEnergy===S.reviewMode;b.classList.toggle('active',active);b.setAttribute('aria-selected',String(active));}
  $('#result-badge').textContent=job.report.pending.length?'확인 대기 포함':job.status==='done'?'저장 검증 완료':'계산 검증 완료';$('#result-badge').className=`badge ${job.report.pending.length?'warning':'success'}`;
  $('#metric-total').textContent=num(r.totals.total);$('#metric-yoy').textContent=r.yearComparisonAvailable?`${r.yearlyLarge.length}개`:'자료 없음';$('#metric-missing').textContent=`${r.missing.length}개`;
  const notes=[];
  if(r.layout)notes.push(`연도·월 헤더 확인: ${job.year}년 ${job.month}월 ${r.layout.targetColumn}열 / 전월 ${r.layout.previousColumn}열${r.layout.previousYearColumn?` / 전년 동기 ${r.layout.previousYearColumn}열`:''}`);
  if(r.yearExtension)notes.push(`${r.yearExtension.fromYear+1}~${r.yearExtension.toYear}년 영역을 기존 16열 양식으로 확장했습니다. 이전 해 사용량은 복사하지 않았습니다.`);
  if(r.pending.length)notes.push(`43-2·56-1·303동 중 ${r.pending.length}개가 별도 수령 확인 대기입니다. ${r.mode==='gas'||job.mode==='gas'?'이 값은 확정되지 않았으므로 최종 공시 완료로 보지 마세요.':'CSV 계산값을 사용했으며 별도 수령값과 최종 대조해야 합니다.'}`);
  if(r.totals.campus!==undefined)notes.push(`관악 합계 ${num(r.totals.total)} / 연건 합계 ${num(r.totals.campus)}. 함춘회관은 본관 합산입니다.`);
  if(!r.yearComparisonAvailable)notes.push('전년도 같은 월의 헤더를 확인할 수 없어 전년 동기 비교를 제공하지 않습니다.');
  if(r.yearZero.length)notes.push(`전년값 0에서 사용량이 발생한 ${r.yearZero.length}개 항목은 증감률을 계산하지 않습니다.`);
  notes.push(`전월 재현 ${r.totals.previousValidated}개 행 검증 완료. 전월 대비 ±20% 초과는 ${r.monthlyLarge.length}개로 전년 동기와 별도입니다.`);
  $('#result-notes').replaceChildren(...notes.map(text=>Object.assign(document.createElement('p'),{textContent:text})));
  $('#apply').classList.toggle('hidden',job.status!=='ready');
  $('#download-panel').classList.toggle('hidden',!job.files.length);
  $('#download-hint').textContent=job.status==='ready'?(job.mode==='gas'?'검토 엑셀을 먼저 확인하세요. 통합시트는 결과 생성 후 내려받을 수 있습니다.':'전력사용량정리를 지금 내려받을 수 있습니다. 통합시트는 결과 생성 후 추가됩니다.'):'필요한 결과 파일을 각각 내려받으세요.';
  const downloadLabels={master:'통합시트 다운로드',summary:'전력사용량정리 다운로드',review:'검토 엑셀 다운로드',csv:'비교 CSV 다운로드'};
  $('#downloads').innerHTML=job.files.map((f,i)=>`<a class="download-item ${f.key==='summary'?'summary-download':''}" data-download="${i}" href="${esc(f.url)}">${icon('file')}<span>${esc(downloadLabels[f.key]??f.label)}<small>${esc(f.name)}</small></span></a>`).join('');
  renderTable();updateContext();
}
async function downloadFile(file){
  try{
    const r=await fetch(file.url);if(!r.ok){const value=await r.json();throw new Error(value.error??'파일을 내려받을 수 없습니다.');}
    const url=URL.createObjectURL(await r.blob());const link=document.createElement('a');link.href=url;link.download=file.name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(e){toast(e.message);}
}
$('#downloads').addEventListener('click',e=>{const link=e.target.closest('[data-download]');if(!link)return;const file=S.job?.files[Number(link.dataset.download)];if(!file)return;e.preventDefault();downloadFile(file);});
function friendly(text){
  if(text.includes('BadZipFile')||text.includes('not a zip file'))return '엑셀 파일을 읽을 수 없습니다. 확장자만 바꾼 파일이 아닌 정상적인 원본 .xlsx 파일을 선택하세요.';
  if(text.includes('No source records'))return '선택한 사용월의 CSV 행이 없습니다. 작성월이 아닌 실제 사용월과 CSV 파일을 확인하세요.';
  if(text.includes('Historical SFIMS result does not reproduce'))return '전월 가스값이 SFIMS 분배 결과와 다릅니다. 기준 통합시트·원본 월·분배표를 확인해야 하므로 저장하지 않았습니다.';
  if(text.includes('Prior-template rules do not match'))return '전월 전력사용량정리의 J열을 기존 규칙으로 재현하지 못했습니다. 기준 양식을 확인하세요.';
  if(text.includes('PermissionError')||text.includes('EACCES'))return '파일 접근이 차단됐습니다. 엑셀 파일을 닫고, 실행 환경과 파일 접근 권한을 확인해주세요.';
  if(text.includes('Unmatched')||text.includes('Unmapped'))return '기준 양식에 연결되지 않는 동번호가 있습니다. 새 동이나 동번호 변경 여부를 확인해주세요.';
  return text.split('\n').filter(Boolean).slice(0,3).join('\n');
}
async function poll(id){
  clearTimeout(S.poll);
  try{const job=await api(`/api/jobs/${id}`);if(S.job?.id!==id)return;openJob(job);if(['queued','running','applying'].includes(job.status))S.poll=setTimeout(()=>poll(id),1100);else updateContext();}catch(e){
    if(S.job?.id!==id)return;
    if(e.status===401||e.status===403){$('#progress-text').textContent='서버 연결이 갱신됐습니다. 화면을 새로고침한 뒤 실행 기록을 확인하세요.';toast(e.message);return;}
    $('#progress-text').textContent='연결이 잠시 끊겼습니다. 작업 상태를 다시 확인하고 있습니다.';
    S.poll=setTimeout(()=>poll(id),2500);
  }
}
function renderTable(){
  const r=selectedReport();if(!r)return;const filter=$('#review-filter').value;const search=$('#search').value.trim().toLowerCase();
  let rows=r.rows.filter(row=>filter==='all'||filter==='yearly'&&row.yearlyRate!==null&&Math.abs(row.yearlyRate)>.2||filter==='monthly'&&row.monthlyRate!==null&&Math.abs(row.monthlyRate)>.2||filter==='pending'&&row.pending||filter==='missing'&&row.missing||filter==='zero'&&!row.pending&&row.previousYear===0&&row.current>0);
  if(search)rows=rows.filter(row=>(row.code.replaceAll('_','-')+' '+row.name).toLowerCase().includes(search));
  const monthly=['monthly','missing'].includes(filter);
  $('#review-body').closest('table').querySelectorAll('th')[4].textContent=monthly?'전월 증감률':'전년 증감률';
  $('#review-body').innerHTML=rows.length?rows.map(row=>{const v=monthly?row.monthlyRate:row.yearlyRate;return `<tr><td><strong>${esc(row.code.replaceAll('_','-'))}</strong><small>${esc(row.campus)} / ${esc(row.name)}</small></td><td>${num(row.previous)}</td><td>${row.pending&&(r.mode==='gas'||S.job.mode==='gas')?'확인 대기':num(row.current)}</td><td>${num(row.previousYear)}</td><td class="${v>0?'rate-up':v<0?'rate-down':''}">${rate(v)}</td><td>${esc(row.status)}</td></tr>`;}).join(''):'<tr><td colspan="6" class="empty">해당 조건의 항목이 없습니다.</td></tr>';
  $('#result-row-count').textContent=`${rows.length}개 표시 / 전체 ${r.rows.length}개`;
}
$('#review-filter').add(new Option('전년값 0 / 증감률 제외','zero'));$('#review-filter').addEventListener('change',renderTable);$('#search').addEventListener('input',renderTable);
function selectReview(value){if(!S.job?.report?.combined||!['gas','electricity'].includes(value))return;S.reviewMode=value;openJob(S.job);}
for(const b of document.querySelectorAll('[data-review-energy]'))b.addEventListener('click',()=>selectReview(b.dataset.reviewEnergy));
function confirm(action){if(!S.job||action!=='apply')return;S.confirm={action,id:S.job.id,version:S.viewVersion};const pending=S.job.report.pending.length;const location=S.job.report.combined?layoutLabel(S.job.report.layout,'both'):`${S.job.report.targetColumn}열`;$('#confirm-title').textContent='결과 파일을 생성할까요?';$('#confirm-text').textContent=`${S.job.year}년 ${S.job.month}월 ${location}에 반영한 복사본을 만듭니다. 원본 파일은 변경하지 않습니다.`;$('#ack-row').classList.toggle('hidden',!pending);$('#ack-pending').checked=false;$('#confirm-action').textContent='결과 생성';$('#confirm-action').disabled=!!pending;$('#confirm-dialog').showModal();}
$('#ack-pending').addEventListener('change',()=>$('#confirm-action').disabled=!$('#ack-pending').checked);
$('#apply').addEventListener('click',()=>confirm('apply'));
async function runConfirmation(){
  if(S.confirming||!S.confirm)return;
  const {action,id,version}=S.confirm;
  if(S.job?.id!==id||S.viewVersion!==version){$('#confirm-dialog').close();toast('검토 대상이 변경됐습니다. 결과를 다시 확인해주세요.');return;}
  S.confirming=true;$('#confirm-action').disabled=true;
  try{
    const result=await api(`/api/jobs/${id}/${action}`,{ackPending:$('#ack-pending').checked});if(S.confirm?.id===id&&S.confirm.version===version)$('#confirm-dialog').close();
    if(S.job?.id===id&&S.viewVersion===version){openJob(result);poll(id);}else toast('요청한 결과 생성은 실행 기록에서 확인할 수 있습니다.');
  }catch(e){toast(e.message);$('#confirm-action').disabled=false;}finally{S.confirming=false;}
}
$('#confirm-action').addEventListener('click',runConfirmation);
async function loadHistoryJob(id){
  const sequence=++S.historySeq,version=S.viewVersion;
  try{const j=await api(`/api/jobs/${id}`);if(sequence!==S.historySeq||version!==S.viewVersion)return;clearManual();$('#year').value=String(j.year);$('#month').value=String(j.month);$('#source-month').value=String(j.month);mode(j.mode);openJob(j);if(['queued','running','applying'].includes(j.status))poll(j.id);}catch(e){if(sequence===S.historySeq)toast(e.message);}
}
async function history(){try{const jobs=await api('/api/jobs');$('#history-list').innerHTML=jobs.length?jobs.map(j=>`<button class="history-item" data-job="${esc(j.id)}"><div><strong>${j.year}년 ${j.month}월 ${energyLabel(j.mode)}</strong><p>${esc(new Date(j.createdAt).toLocaleString('ko-KR'))} / ${esc(j.step)}</p></div><span class="badge ${j.status==='done'?'success':j.status==='error'?'warning':''}">${esc({queued:'대기 중',running:'계산 중',ready:'검토 대기',applying:'저장 중',done:'완료',error:'확인 필요'}[j.status])}</span></button>`).join(''):'<div class="card empty">아직 실행 기록이 없습니다. 자료 업데이트에서 첫 작업을 시작하세요.</div>';for(const b of document.querySelectorAll('[data-job]'))b.addEventListener('click',()=>loadHistoryJob(b.dataset.job));}catch(e){toast(e.message);}}
$('#refresh-history').addEventListener('click',history);
(async()=>{try{S.boot=await api('/api/bootstrap');$('#year').value=String(S.boot.year);$('#month').value=String(S.boot.month);$('#source-month').value=String(S.boot.month);mode(S.mode);view('home');}catch(e){toast(e.message);$('#form-hint').textContent='연결하지 못했습니다. 실행 파일로 서버를 시작한 뒤 새로고침하세요.';}})();
