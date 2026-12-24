import fs from 'node:fs/promises';
import path from 'node:path';
import { Workbook, SpreadsheetFile } from '@oai/artifact-tool';
const work=path.resolve(process.argv[2]);
const report=JSON.parse(await fs.readFile(path.join(work,'review.json'),'utf8'));
const book=Workbook.create();
const reviews=report.combined?[[report.gas,'가스검토','GasReview'],[report.electricity,'전기검토','ElectricityReview']]:[[report,'사용량검토','EnergyReview']];
const sheets=reviews.map(([report,name,table])=>{
const sheet=book.worksheets.add(name);
sheet.showGridLines=true;
const last=report.rows.length+1;
sheet.getRange(`A1:J${last}`).format.font={name:'Arial',size:10};
sheet.getRange('A1:J1').values=[['캠퍼스','동번호','건물명',`${report.month-1}월 사용량`,`${report.month}월 사용량`,'전월 증감률',`${report.year-1}년 ${report.month}월`,'전년 동기 증감률','확인 상태','통합시트 행']];
sheet.getRange(`A2:J${last}`).values=report.rows.map(r=>[r.campus,r.code.replaceAll('_','-'),r.name,r.previous,r.current,null,r.previousYear,null,r.status,r.row]);
for(let i=0;i<report.rows.length;i++) {
  const r=i+2;const pending=report.rows[i].rateUnavailable;
  sheet.getRange(`F${r}`).formulas=[[pending?'="n.a."':`=IF(OR(D${r}="",D${r}=0,E${r}=""),"n.a.",(E${r}-D${r})/D${r})`]];
  sheet.getRange(`H${r}`).formulas=[[pending?'="n.a."':`=IF(OR(G${r}="",G${r}=0,E${r}=""),"n.a.",(E${r}-G${r})/G${r})`]];
}
sheet.tables.add(`A1:J${last}`,true,table).style='TableStyleLight1';
sheet.getRange('A1:J1').format.fill='#F2F2F2';sheet.getRange('A1:J1').format.font.bold=true;
sheet.getRange('A1:J1').format.horizontalAlignment='center';sheet.getRange('A1:J1').format.wrapText=true;sheet.getRange('A1:J1').format.rowHeight=32;
sheet.getRange(`A2:J${last}`).format.rowHeight=22;
for(const [col,width] of Object.entries({A:10,B:14,C:37,D:19,E:19,F:17,G:23,H:20,I:28,J:14}))sheet.getRange(`${col}1:${col}${last}`).format.columnWidth=width;
for(const col of ['D','E','G'])sheet.getRange(`${col}2:${col}${last}`).format.numberFormat='#,##0.000;-#,##0.000;"-"';
for(const col of ['F','H']){sheet.getRange(`${col}2:${col}${last}`).format.numberFormat='+0.0%;-0.0%;"-"';sheet.getRange(`${col}2:${col}${last}`).format.horizontalAlignment='right';}
sheet.getRange(`D2:J${last}`).format.verticalAlignment='center';sheet.freezePanes.freezeRows(1);
return {sheet,report};
});
book.recalculate();
for(const {sheet,report} of sheets){
for(let i=0;i<report.rows.length;i++)for(const [col,key] of [['F','monthlyRate'],['H','yearlyRate']]) {
  const actual=sheet.getRange(`${col}${i+2}`).values[0][0];const expected=report.rows[i][key];
  if(expected===null?actual!=='n.a.':typeof actual!=='number'||Math.abs(actual-expected)>1e-9)throw new Error(`검토 수식 불일치: ${col}${i+2}`);
}
}
await (await SpreadsheetFile.exportXlsx(book)).save(path.join(work,'검토목록.xlsx'));
console.log('Review workbook saved and verified.');process.exit(0);
