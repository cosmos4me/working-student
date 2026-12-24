import {PYODIDE_URL,initialize} from './runtime.mjs';
let ready,queue=Promise.resolve(),current;
globalThis.browserProgress=(step,progress=5)=>postMessage({type:'progress',id:current,step,progress});
async function runtime(){
  if(!ready)ready=(async()=>{const {loadPyodide}=await import(PYODIDE_URL+'pyodide.mjs');const manifest=await (await fetch('/python/manifest.json')).json();return initialize(loadPyodide,manifest,{options:{indexURL:PYODIDE_URL},progress:browserProgress,readSource:async file=>{const response=await fetch('/python/'+file);if(!response.ok)throw Error('계산 코드를 불러오지 못했습니다.');return new Uint8Array(await response.arrayBuffer());}});})().catch(error=>{ready=null;throw error;});return ready;
}
async function execute({id,action,data}){
  current=id;const py=await runtime();
  if(action==='write'){py.FS.mkdirTree(data.path.slice(0,data.path.lastIndexOf('/')));py.FS.writeFile(data.path,new Uint8Array(data.bytes));return {};}
  if(action==='read'){return {bytes:py.FS.readFile(data.path)};}
  if(action==='remove'){py.globals.set('_remove_path',data.path);py.runPython("import shutil\nassert _remove_path.startswith('/data/')\nshutil.rmtree(_remove_path,ignore_errors=True)");return {};}
  py.globals.set('_action',action);py.globals.set('_body',JSON.stringify(data));return JSON.parse(await py.runPythonAsync('pipeline.run_json(_action,_body)'));
}
self.onmessage=({data})=>{queue=queue.catch(()=>{}).then(async()=>{try{const result=await execute(data);postMessage({id:data.id,result});}catch(error){postMessage({id:data.id,error:String(error.message??error)});}finally{current=null;}});};
