import test from 'node:test';
import assert from 'node:assert/strict';
import {allowedFormats,detectInputFormat} from './input_formats.mjs';
test('data roles accept spreadsheet and delimited-text extensions',()=>{
  for(const role of ['gas','csv','boundary'])assert.deepEqual(allowedFormats[role],['.xls','.xlsx','.csv','.tsv']);
});
test('actual content determines the reader rather than a renamed suffix',()=>{
  assert.equal(detectInputFormat(Buffer.from('d0cf11e0a1b11ae100','hex'),'gas'),'xls');
  assert.equal(detectInputFormat(Buffer.from('504b0304','hex'),'csv'),'xlsx');
  assert.equal(detectInputFormat(Buffer.from('a,b\n1,2'),'boundary'),'text');
  assert.equal(detectInputFormat(Buffer.from('fffe61002c006200','hex'),'gas'),'text');
});
test('workbook templates require a format that retains sheets and formulas',()=>{
  for(const role of ['master','sfims','summary']){
    assert.throws(()=>detectInputFormat(Buffer.from('a,b'),'master'),/XLSX/);
    assert.equal(detectInputFormat(Buffer.from('PK\x03\x04'),role),'xlsx');
  }
});
test('BEMS archives use a separate upload role and ZIP signature',()=>{
  assert.deepEqual(allowedFormats.bemsZip,['.zip']);assert.equal(detectInputFormat(Buffer.from('504b0304','hex'),'bemsZip'),'zip');
  assert.throws(()=>detectInputFormat(Buffer.from('not a zip'),'bemsZip'),/ZIP/);
  assert.ok(!allowedFormats.bems.includes('.zip'));assert.ok(!allowedFormats.master.includes('.zip'));
});
