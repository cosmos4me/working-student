// Stage 2: validated J values + facility source -> complete integrated electricity month.
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const options={};
for(let i=2;i<process.argv.length;i++){
    const key=process.argv[i];
    if(key==='--apply')options.apply=true;
    else if(['--summary-input','--integrated-input','--boundary-input','--month','--year','--python','--xls-deps'].includes(key))options[key.slice(2)]=process.argv[++i];
    else throw new Error(`Unknown option: ${key}`);
}
if(!['summary-input','integrated-input','boundary-input','month'].every(key=>options[key]))throw new Error('Required: --summary-input --integrated-input --boundary-input --month (add --apply to save)');
const directory=path.dirname(fileURLToPath(import.meta.url));
const args=[path.join(directory,'apply_electricity_month_xml.py'),path.resolve(options['summary-input']),path.resolve(options['integrated-input']),'--month',options.month,'--boundary-input',path.resolve(options['boundary-input'])];
if(options.year)args.push('--year',options.year);
if(options['xls-deps'])args.push('--xls-deps',path.resolve(options['xls-deps']));
if(options.apply)args.push('--apply');
const result=spawnSync(options.python??process.env.ELECTRICITY_PYTHON??'python',args,{encoding:'utf8',windowsHide:true});
if(result.error||result.status!==0)throw new Error(result.stderr||result.error?.message||'Electricity integration failed');
console.log(result.stdout.trim());
