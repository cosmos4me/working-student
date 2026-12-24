import fs from 'node:fs/promises';
import { FileBlob, SpreadsheetFile } from '@oai/artifact-tool';

const [referencePath,calculationPath,outputPath]=process.argv.slice(2);
if(!referencePath||!calculationPath||!outputPath)throw new Error('Usage: node write_electricity_summary.mjs reference.xlsx calculation.json output.xlsx');
const data=JSON.parse(await fs.readFile(calculationPath,'utf8'));
if(data.raw_values.length!==242||data.j_values.length!==219||data.facility_values.length!==11)throw new Error('Unexpected range shape');
if(Math.abs(data.raw_total+data.facility_total-data.disclosure_total)>1e-6)throw new Error('Calculation reconciliation failed');
const workbook=await SpreadsheetFile.importXlsx(await FileBlob.load(referencePath));
const sheet=workbook.worksheets.getItem('Sheet1');
const rawSheet=workbook.worksheets.getItem('Sheet2');
const before=await workbook.render({sheetName:'Sheet1',range:'A1:J18',scale:1,format:'png'});
await fs.writeFile(outputPath+'.before.png',new Uint8Array(await before.arrayBuffer()));
sheet.getRange('C3:C244').values=data.raw_values.map(v=>[v]);
sheet.getRange('F3:F13').values=data.facility_values.map(v=>[v]);
sheet.getRange('J3:J221').clear({applyTo:'contents'});
sheet.getRange('J3:J221').values=data.j_values.map(v=>[v]);
sheet.getRange('C245').values=[[data.raw_total]];
sheet.getRange('F14').values=[[data.facility_total]];
sheet.getRange('J222').values=[[data.disclosure_total]];
rawSheet.getRange('A2:E300').clear({applyTo:'contents'});
rawSheet.getRange(`A2:E${data.source_rows.length+1}`).values=data.source_rows;
workbook.recalculate();
const savedJ=sheet.getRange('J3:J221').values;
for(let i=0;i<219;i++)if(Math.abs(Number(savedJ[i][0])-data.j_values[i])>1e-6)throw new Error(`J mismatch ${i+3}`);
const errors=await workbook.inspect({kind:'match',sheetId:sheet.name,range:'A1:J245',searchTerm:'#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!',options:{useRegex:true,maxResults:30}});
console.log(errors.ndjson);
if(!errors.ndjson.includes('matched 0'))throw new Error('Formula error scan failed');
for(const [name,range] of [['top','A1:J18'],['300','G173:J195'],['total','G211:J222']]){
    const preview=await workbook.render({sheetName:'Sheet1',range,scale:1,format:'png'});
    await fs.writeFile(outputPath+`.${name}.png`,new Uint8Array(await preview.arrayBuffer()));
}
const output=await SpreadsheetFile.exportXlsx(workbook);
await output.save(outputPath);
console.log(JSON.stringify({output:outputPath,sourceRecords:data.source_records,raw:data.raw_total,facility:data.facility_total,total:data.disclosure_total}));
