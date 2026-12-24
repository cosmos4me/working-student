/** Monthly gas entry point: aggregate -> SFIMS allocate -> verify -> gas only. */
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const base = path.dirname(fileURLToPath(import.meta.url));
const options = {};
const aliases = {'--gas-input':'source', '--source':'source', '--distribution-input':'distribution', '--distribution':'distribution', '--disclosure-input':'integrated', '--integrated':'integrated', '--year':'year', '--month':'month', '--source-month':'sourceMonth', '--python':'python', '--workdir':'workdir'};
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg === '--apply') options.apply = true;
  else if (arg === '--help' || arg === '-h') options.help = true;
  else if (aliases[arg] && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) options[aliases[arg]] = process.argv[++i];
  else throw new Error(`Unknown option or missing value: ${arg}`);
}
if (options.help) {
  console.log('node gas_disclosure_pipeline.mjs --source RAW.xlsx --distribution SFIMS.xlsx --integrated MASTER.xlsx --source-month 9 --month 9 [--year 2026] [--python python.exe] [--apply]');
  console.log('Default: review only. --apply: update only the fifth gas sheet and specified month. January requires a separately confirmed prior-year baseline and is not automated.');
  process.exit(0);
}
for (const key of ['source', 'distribution', 'integrated', 'sourceMonth', 'month']) if (!options[key]) throw new Error(`Required option: ${key}`);
for (const key of ['month', 'sourceMonth']) if (!Number.isInteger(Number(options[key])) || Number(options[key]) < 2 || Number(options[key]) > 12) throw new Error(`${key}: supported months are 2..12; January/year rollover needs explicit prior-year verification.`);

const bundledPython = path.join(os.homedir(), '.cache', 'codex-runtimes', 'codex-primary-runtime', 'dependencies', 'python', 'python.exe');
const python = options.python ?? process.env.GAS_PYTHON ?? await fs.access(bundledPython).then(() => bundledPython, () => 'python');
const workdir = options.workdir ? path.resolve(options.workdir) : await fs.mkdtemp(path.resolve('outputs', `gas_${String(options.month).padStart(2, '0')}_`)).catch(async e => {
  if (e.code !== 'ENOENT') throw e;
  await fs.mkdir(path.resolve('outputs'), {recursive:true});
  return fs.mkdtemp(path.resolve('outputs', `gas_${String(options.month).padStart(2, '0')}_`));
});
function run(exe, args) {
  const result = spawnSync(exe, args, {stdio:'inherit', windowsHide:true});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Pipeline stopped; command exit status ${result.status}`);
}
const args = [path.join(base, 'gas_sfims_pipeline.py'), '--source', path.resolve(options.source), '--distribution', path.resolve(options.distribution), '--integrated', path.resolve(options.integrated), '--source-month', options.sourceMonth, '--month', options.month, '--workdir', workdir];
if(options.year)args.push('--year',options.year);
run(python, args);
run(process.execPath, [path.join(base, 'verify_gas_sfims.mjs'), workdir]);
if (options.apply) {
  run(python, [...args, '--apply']);
  run(process.execPath, [path.join(base, 'verify_gas_sfims.mjs'), workdir, '--after']);
} else console.log('REVIEW ONLY: original workbooks were not modified. Use --apply only after checking month mapping and flagged rows.');
console.log(`Verification directory: ${workdir}`);
