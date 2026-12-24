export const PYODIDE_URL='https://cdn.jsdelivr.net/pyodide/v314.0.8/full/';
export const wheels=['openpyxl==3.1.5','et-xmlfile==2.0.0','xlrd==2.0.2','formulas==1.3.4','schedula==1.6.15','numpy-financial==1.0.0','click==8.5.1','tqdm==4.70.2'];
export async function initialize(loadPyodide,files,{readSource,progress=()=>{},options={}}={}){
  progress('계산 환경 준비 중');const [py,sources]=await Promise.all([loadPyodide(options),Promise.all(files.map(async file=>[file,await readSource(file)]))]);
  await py.loadPackage(['micropip','numpy','scipy','pandas','regex','python-dateutil']);
  await py.runPythonAsync(`import micropip\nawait micropip.install(${JSON.stringify(wheels)},deps=False)`);
  for(const [file,data] of sources){const output='/app/'+file;py.FS.mkdirTree(output.slice(0,output.lastIndexOf('/')));py.FS.writeFile(output,data);}
  py.FS.mkdirTree('/data');py.runPython("import sys\nsys.path.insert(0,'/app/browser')\nimport pipeline");return py;
}
