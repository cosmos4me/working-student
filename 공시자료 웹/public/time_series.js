// Separate page state for the two notebook workflows; disclosure inputs are untouched.
(()=>{
  const states={ebvs:{},bems:{}};
  const label={ebvs:'EVS',bems:'BEMS'};
  const q=(mode,id)=>document.querySelector(`#${mode}-${id}`);
  const settingKeys={ebvs:['nameMap','regionMap','excludedCodes'],bems:[]};
  function buildingValues(){return Array.from({length:states.bems.buildingCount},(_,i)=>q('bems','building'+(i+1)).value);}
  function settings(mode){return SeriesSettings.fromText(mode,mode==='bems'?{buildings:buildingValues()}:Object.fromEntries(settingKeys[mode].map(k=>[k,q(mode,k).value])));}
  function settingsChanged(mode){const s=states[mode];refresh(mode);if(!validate(mode,s.files)&&!s.uploading&&!s.uploads.length)selectFiles(mode,s.files);}
  function renderBuildings(values){
    states.bems.buildingCount=values.length;
    q('bems','buildings').innerHTML=values.map((value,i)=>`<div class="building-entry"><label class="series-setting-field" for="bems-building${i+1}">대상 동 ${i+1}<input id="bems-building${i+1}" inputmode="numeric" maxlength="4" autocomplete="off" value="${esc(value)}"></label><button type="button" class="text-button" id="bems-remove${i+1}" aria-label="대상 동 ${i+1} 삭제">삭제</button></div>`).join('');
    values.forEach((value,i)=>{const field=q('bems','building'+(i+1));field.value=value;field.addEventListener('input',()=>refresh('bems'));field.addEventListener('change',()=>settingsChanged('bems'));const remove=q('bems','remove'+(i+1));remove.disabled=values.length===1;remove.addEventListener('click',()=>{if(states.bems.buildingCount===1)return;const next=buildingValues();next.splice(i,1);renderBuildings(next);settingsChanged('bems');});});
  }
  function period(mode){return q(mode,'year').value+String(q(mode,'month').value).padStart(2,'0');}
  function expected(mode){return settings(mode).buildings.flatMap(b=>['에너지원별','용도별'].map(s=>`${period(mode)}_${b}_${s}`));}
  const isArchive=(mode,files)=>mode==='bems'&&files.length===1&&/\.zip$/i.test(files[0].name);
  function validate(mode,files){
    let options;try{options=settings(mode);}catch(e){return e.message;}
    const archive=isArchive(mode,files);
    const count=mode==='ebvs'?1:options.buildings.length*2;
    if(!archive&&files.length!==count)return mode==='ebvs'?'원본 파일 1개를 선택하세요.':`BEMS 파일 ${count}개 또는 ZIP 1개를 선택하세요.`;
    if(files.some(f=>f.size===0||f.size>32*1024*1024))return '빈 파일은 사용할 수 없으며 파일당 32MB까지 가능합니다.';
    if(archive)return null;
    if(files.some(f=>!/^.+\.(xls|xlsx|csv|tsv)$/i.test(f.name)||f.name.startsWith('~$')))return '잠금 파일이 아닌 XLS·XLSX·CSV·TSV 원본을 선택하세요.';
    if(mode==='bems'){
      const names=files.map(f=>f.name.normalize('NFC').replace(/\.(xls|xlsx|csv|tsv)$/i,''));
      if(new Set(names).size!==count)return '같은 동·종류의 파일이 중복됐습니다.';
      const missing=expected(mode).filter(n=>!names.includes(n));if(missing.length)return '파일명 또는 기준 연월을 확인하세요. 필요한 파일: '+missing.join(', ');
    }
    return null;
  }
  function refresh(mode){
    const s=states[mode];const error=validate(mode,s.files??[]),busy=s.uploading||s.submitting||['queued','running'].includes(s.job?.status);
    let options;try{options=settings(mode);}catch{}
    const count=mode==='ebvs'?1:(options?.buildings.length??s.buildingCount)*2;
    q(mode,'run').disabled=!!busy||!!error||s.uploads?.length!==count;
    q(mode,'hint').textContent=s.unpacking?'ZIP 확인 중':s.uploading?`파일 확인 중 ${s.uploads?.length??0}/${s.files.length}개`:s.uploadError??error??'실행할 수 있습니다.';
    q(mode,'selected').innerHTML=(s.archiveName?`<li><strong>ZIP: ${esc(s.archiveName)} → 원본 ${s.files.length}개 확인</strong></li>`:'')+(s.files??[]).map(f=>`<li>${icon('file')}<span>${esc(f.name)}<small>${(f.size/1024).toFixed(0)} KB</small></span></li>`).join('');
    if(mode==='bems'){q(mode,'expected').innerHTML=options?expected(mode).map(name=>`<li>${esc(name)}.xls</li>`).join(''):'';q(mode,'file-count').textContent=`${count}개`;q(mode,'file-label').textContent=`BEMS 파일 ${count}개 또는 ZIP 1개 선택`;}
  }
  async function removeUploads(list){await Promise.allSettled((list??[]).map(a=>api(`/api/uploads/${a.id}`,undefined,'DELETE')));}
  function infer(mode,files){
    const candidates=files.map(f=>f.name.match(mode==='bems'?/^(\d{4})(\d{2})_/:/(20\d{2})(0[1-9]|1[0-2])\d{2}/)).filter(Boolean);
    const periods=new Set(candidates.map(m=>m[1]+m[2]));
    if(periods.size===1){const p=[...periods][0];if(+p.slice(0,4)>=2015&&+p.slice(0,4)<=2100&&+p.slice(4)>=1&&+p.slice(4)<=12){q(mode,'year').value=p.slice(0,4);q(mode,'month').value=String(+p.slice(4));}}
  }
  async function selectFiles(mode,files){
    const s=states[mode],version=++s.version,old=s.uploads;s.historySelection=(s.historySelection??0)+1;clearTimeout(s.timer);s.files=[...files];s.uploads=[];s.uploading=false;s.unpacking=false;s.archiveName=null;s.job=null;s.uploadError=null;infer(mode,s.files);renderJob(mode);refresh(mode);removeUploads(old);
    const error=validate(mode,s.files);if(error)return;
    s.uploading=true;refresh(mode);
    try{
      if(isArchive(mode,s.files)){
        const archive=s.files[0],form=new FormData();form.append('file',archive);
        const response=await fetch('/api/upload?kind=bemsZip',{method:'POST',headers:{'X-Local-Token':token},body:form}),a=await response.json();if(!response.ok)throw Error(a.error);
        try{
          if(version!==s.version)return;
          s.unpacking=true;refresh(mode);const result=await api('/api/series/unpack',{input:a.id});
          if(version!==s.version){removeUploads(result.files);return;}
          s.files=result.files;s.uploads=result.files;s.archiveName=archive.name;infer(mode,s.files);
        }finally{await removeUploads([a]);}
        return;
      }
      for(const file of s.files){
        const form=new FormData();form.append('file',file);const r=await fetch(`/api/upload?kind=${mode}`,{method:'POST',headers:{'X-Local-Token':token},body:form}),a=await r.json();if(!r.ok)throw Error(a.error);
        if(version!==s.version){removeUploads([a]);return;}s.uploads.push(a);refresh(mode);
      }
    }catch(e){if(version===s.version){s.uploadError=e.message;await removeUploads(s.uploads);s.uploads=[];}}
    finally{if(version===s.version){s.uploading=false;s.unpacking=false;refresh(mode);}}
  }
  async function start(mode){
    const s=states[mode];if(q(mode,'run').disabled||s.submitting)return;
    const version=s.version,uploads=s.uploads;s.historySelection=(s.historySelection??0)+1;s.submitting=true;refresh(mode);
    try{
      const job=await api('/api/series/jobs',{mode,year:+q(mode,'year').value,month:+q(mode,'month').value,settings:settings(mode),inputs:uploads.map(a=>a.id)});
      if(s.version!==version){toast('시작한 작업은 해당 도구의 실행 기록에서 확인할 수 있습니다.');return;}
      s.uploads=[];s.files=[];q(mode,'files').value='';s.job=job;renderJob(mode);poll(mode,job.id);
    }catch(e){toast(e.message);}finally{s.submitting=false;refresh(mode);}
  }
  function renderJob(mode){
    const s=states[mode],job=s.job;for(const key of ['progress','result','error'])q(mode,key).classList.add('hidden');if(!job)return;
    const running=['queued','running'].includes(job.status);q(mode,'progress').classList.toggle('hidden',!running);
    q(mode,'progress-text').textContent=job.step??'';q(mode,'progress-bar').value=job.progress??0;
    if(job.status==='error'){q(mode,'error').classList.remove('hidden');q(mode,'error-text').textContent=job.error?.split('\n').slice(-6).join('\n')??'입력 자료를 확인하세요.';return;}
    if(job.status!=='done')return;
    const r=job.report;q(mode,'result').classList.remove('hidden');q(mode,'result-title').textContent=`${job.year}년 ${job.month}월 ${label[mode]} 결과`;
    q(mode,'metrics').innerHTML=[['입력 데이터',`${num(r.inputRows)}행`],[mode==='ebvs'?'장비 수':'건물 수',`${r.deviceCount??r.buildingCount}개`],['생성 CSV',`${r.fileCount}개`]].map(([k,v])=>`<div><span>${k}</span><strong>${v}</strong></div>`).join('');
    const used=r.settings;const applied=used?(mode==='bems'?`적용 동번호: ${used.buildings.join(', ')}`:`적용 이름표: ${Object.entries(used.nameMap).map(([k,v])=>`${k}=${v}`).join(', ')} / 지역: ${Object.entries(used.regionMap).map(([k,v])=>`${k}=${v}`).join(', ')}`):'';
    q(mode,'applied').textContent=applied;
    q(mode,'notes').replaceChildren(...[`기간: ${r.firstDate} ~ ${r.lastDate}`,...r.warnings].filter(Boolean).map(text=>Object.assign(document.createElement('p'),{textContent:text})));
    q(mode,'outputs').innerHTML=r.files.map(f=>`<tr><td>${esc(f.path)}</td><td>${f.rows}행</td><td>${f.hours}개</td></tr>`).join('');
    q(mode,'download').textContent='CSV ZIP 다운로드';q(mode,'download').href=job.files[0].url;q(mode,'zip-name').textContent=job.files[0].name;
  }
  async function poll(mode,id){
    const s=states[mode];clearTimeout(s.timer);
    try{const job=await api(`/api/series/jobs/${id}`);if(s.job?.id!==id)return;s.job=job;renderJob(mode);refresh(mode);if(['queued','running'].includes(job.status))s.timer=setTimeout(()=>poll(mode,id),1000);else historyList(mode);}
    catch(e){if(s.job?.id===id){q(mode,'progress-text').textContent=e.message;s.timer=setTimeout(()=>poll(mode,id),3000);}}
  }
  async function historyList(mode){
    const s=states[mode],sequence=s.historySequence=(s.historySequence??0)+1;
    try{const jobs=await api(`/api/series/jobs?mode=${mode}`);if(sequence!==s.historySequence)return;q(mode,'history').innerHTML=jobs.length?jobs.map(j=>`<button class="series-history-item" data-series-job="${esc(j.id)}"><div><strong>${j.year}년 ${j.month}월 ${label[mode]}</strong><span>${esc({queued:'대기',running:'처리 중',done:'완료',error:'확인 필요'}[j.status])} · ${esc(new Date(j.createdAt).toLocaleString('ko-KR'))}</span></div></button>`).join(''):'<p>아직 실행 기록이 없습니다.</p>';
      for(const b of q(mode,'history').querySelectorAll('[data-series-job]'))b.addEventListener('click',async()=>{const selected=s.historySelection=(s.historySelection??0)+1;try{const job=await api(`/api/series/jobs/${b.dataset.seriesJob}`);if(selected!==s.historySelection)return;clearTimeout(s.timer);s.job=job;renderJob(mode);refresh(mode);if(['queued','running'].includes(job.status))poll(mode,job.id);}catch(e){if(selected===s.historySelection)toast(e.message);}});
    }catch(e){if(sequence===s.historySequence)q(mode,'history').textContent=e.message;}
  }
  for(const mode of ['ebvs','bems']){
    const s=states[mode];Object.assign(s,{version:0,files:[],uploads:[],job:null});const previous=new Date();previous.setDate(1);previous.setMonth(previous.getMonth()-1);
    for(let year=2015;year<=2100;year++)q(mode,'year').add(new Option(`${year}년`,String(year)));
    for(let month=1;month<=12;month++)q(mode,'month').add(new Option(`${month}월`,String(month)));
    q(mode,'year').value=String(previous.getFullYear());q(mode,'month').value=String(previous.getMonth()+1);
    if(mode==='bems'){renderBuildings([...SeriesSettings.defaultBuildings]);q(mode,'add-building').addEventListener('click',()=>{renderBuildings([...buildingValues(),'']);refresh(mode);q(mode,'building'+s.buildingCount).focus?.();});}
    for(const key of settingKeys[mode]){q(mode,key).value=SeriesSettings.defaultText[key];q(mode,key).addEventListener('input',()=>refresh(mode));q(mode,key).addEventListener('change',()=>settingsChanged(mode));}
    q(mode,'reset-settings').addEventListener('click',()=>{if(mode==='bems')renderBuildings([...SeriesSettings.defaultBuildings]);else for(const key of settingKeys[mode])q(mode,key).value=SeriesSettings.defaultText[key];settingsChanged(mode);});
    for(const select of [q(mode,'year'),q(mode,'month')])select.addEventListener('change',()=>refresh(mode));
    q(mode,'files').addEventListener('change',e=>selectFiles(mode,e.target.files));
    const zone=q(mode,'files').closest('.dropzone');for(const name of ['dragover','dragenter'])zone.addEventListener(name,e=>{e.preventDefault();zone.classList.add('dragover');});for(const name of ['dragleave','drop'])zone.addEventListener(name,e=>{e.preventDefault();zone.classList.remove('dragover');});zone.addEventListener('drop',e=>selectFiles(mode,e.dataTransfer.files));
    zone.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();q(mode,'files').click();}});
    q(mode,'run').addEventListener('click',()=>start(mode));q(mode,'refresh').addEventListener('click',()=>historyList(mode));
    q(mode,'download').addEventListener('click',e=>{e.preventDefault();const file=s.job?.files[0];if(file)downloadFile(file);});refresh(mode);historyList(mode);
  }
})();
