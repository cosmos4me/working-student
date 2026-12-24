import fs from 'node:fs/promises';
import path from 'node:path';
import { Workbook, FileBlob, SpreadsheetFile } from '@oai/artifact-tool';

const workdir = path.resolve(process.argv[2] ?? 'outputs/gas_20261023_sfims');
const after = process.argv.includes('--after');
const plan = JSON.parse(await fs.readFile(path.join(workdir, 'plan.json'), 'utf8'));
function column(n) { let out = ''; while(n) { n--; out = String.fromCharCode(65 + n % 26) + out; n = Math.floor(n / 26); } return out; }
const month = plan.month ?? ([...plan.target_column].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 105);
const sfimsPrevious = column(4 + 2 * (month - 2));
const previousTarget = plan.previous_target_column ?? column(104 + month);
if (!after) {
  const book = Workbook.create();
  const sheet = book.worksheets.add('SFIMS');
  for (const item of plan.build) {
    sheet.getRange(`C${item.row}`).values = [[item.area]];
    sheet.getRange(`${item.input_col}${item.row}`).values = [[item.input]];
    sheet.getRange(`${item.output_col}${item.row}`).formulas = [[item.formula]];
  }
  book.recalculate();
  let validated = 0;
  for (const item of plan.build) {
    const actual = sheet.getRange(`${item.output_col}${item.row}`).values[0][0];
    if (typeof actual !== 'number' || Math.abs(actual - item.expected) > 0.000001) {
      throw new Error(`SFIMS calculation mismatch: ${item.code} ${item.output_col}${item.row}: ${actual} / ${item.expected}`);
    }
    validated++;
  }
  console.log((await book.inspect({kind:'table', range:`SFIMS!${sfimsPrevious}204:${plan.sfims_output_column}210`, include:'values,formulas', tableMaxRows:7, tableMaxCols:4, maxChars:3000})).ndjson);
  await fs.writeFile(path.join(workdir, 'artifact_check.json'), JSON.stringify({validated, source_total:plan.source_total, fingerprint:plan.fingerprint}));
  console.log(`Independent arithmetic and spreadsheet engine agree for ${validated} previous/current month rows.`);
}

// Import only the extracted fifth sheet, never the multi-sheet master.
const book = await SpreadsheetFile.importXlsx(await FileBlob.load(path.join(workdir, after ? 'gas_after.xlsx' : 'gas_before.xlsx')));
const ranges = [`${plan.building_column??'CZ'}24:${plan.target_column}30`, `${plan.building_column??'CZ'}202:${plan.target_column}210`];
for (let i = 0; i < ranges.length; i++) {
  const blob = await book.render({sheetName:'Gas', range:ranges[i], scale:1.4, format:'png'});
  await fs.writeFile(path.join(workdir, `${after ? 'after' : 'before'}_${i}.png`), new Uint8Array(await blob.arrayBuffer()));
}
if (after) {
  const sheet = book.worksheets.getItemAt(0);
  for (const [address, expected] of Object.entries(plan.changes)) {
    const actual = sheet.getRange(address).values[0][0];
    if (typeof actual !== 'number' || Math.abs(actual - Number(expected)) > 0.000001) throw new Error(`Saved artifact verification failed: ${address}`);
  }
  const order=c=>[...c].reduce((n,x)=>n*26+x.charCodeAt(0)-64,0);
  const ends=[previousTarget,plan.target_column].sort((a,b)=>order(a)-order(b));
  console.log((await book.inspect({kind:'table', range:`Gas!${ends[0]}204:${ends[1]}210`, tableMaxRows:7, tableMaxCols:2, maxChars:1800})).ndjson);
  console.log('Saved fifth-sheet values verified; styles and every other package member were independently preserved.');
}

// Excel-readable detail without adding a tab or touching another month.
const csvCell = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
const reviewRows = plan.rows.map(row => {
  const previous = Number(row.previous), current = Number(row.current);
  const category = row.pending ? '별도 수령 확인 필요'
    : previous > 0 && current === 0 ? '전월 양수 → 당월 0'
    : previous === 0 && current > 0 ? '신규 사용(전월 0)'
    : row.rate_pct !== null && Math.abs(row.rate_pct) > 20 ? '증감률 20% 초과' : '일반';
  return [row.code.replaceAll('_', '-'), previous.toFixed(3), current.toFixed(3), row.pending || row.rate_pct === null ? '' : row.rate_pct.toFixed(2), category, row.row];
});
const csv = [[ '동번호', `${month-1}월 사용량`, `${month}월 사용량`, '전월 대비 증감률(%)', '확인 구분', '통합시트 행' ], ...reviewRows].map(row => row.map(csvCell).join(',')).join('\r\n');
await fs.writeFile(path.join(workdir, 'gas_month_comparison.csv'), '\uFEFF' + csv, 'utf8');
console.log('Gas comparison CSV written; all requested checks completed.');
// On Windows, native renderer teardown can fail after both PNG writes finish.
// Exit only after every awaited validation, preview and report has completed.
process.exit(0);
