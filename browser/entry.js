(()=>{
  const original=window.fetch.bind(window);let next=0;const pending=new Map();let loadingShown=false;
  const worker=new Worker('/browser/worker.mjs',{type:'module'});
  const notice=message=>{const node=document.querySelector('#toast');if(node){node.textContent=message;node.classList.remove('hidden');setTimeout(()=>node.classList.add('hidden'),5000);}};
  worker.onmessage=({data})=>{const task=pending.get(data.id);if(!task)return;if(data.type==='progress'){if(!loadingShown&&data.step==='계산 환경 준비 중'){loadingShown=true;notice(data.step);}task.progress?.(data.step,data.progress);return;}pending.delete(data.id);if(data.error)task.reject(Error(data.error));else task.resolve(data.result);};
  worker.onerror=()=>{for(const task of pending.values())task.reject(Error('계산 환경을 시작하지 못했습니다. 새로고침하세요.'));pending.clear();};
  const rpc={call:(action,data,progress)=>new Promise((resolve,reject)=>{const id=++next;pending.set(id,{resolve,reject,progress});worker.postMessage({id,action,data});})};
  const ready=Promise.all([import('/browser/client.mjs'),import('/browser/store.mjs')]).then(async([{BrowserClient},{BrowserStore,MemoryStore}])=>{let store;try{store=await BrowserStore.open();}catch{store=new MemoryStore();notice('이 브라우저에서는 새로고침하면 양식·기록이 사라집니다.');}return new BrowserClient(store,rpc,{notice}).init();});
  window.fetch=async(input,options)=>{const url=new URL(typeof input==='string'?input:input.url,location.href);if(url.origin===location.origin&&url.pathname.startsWith('/api/'))return (await ready).fetch(url.href,options);return original(input,options);};
})();
