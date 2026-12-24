export const dataExtensions=['.xls','.xlsx','.csv','.tsv'];
export const allowedFormats={master:['.xlsx'],sfims:['.xlsx'],summary:['.xlsx'],gas:dataExtensions,csv:dataExtensions,boundary:dataExtensions,ebvs:dataExtensions,bems:dataExtensions,bemsZip:['.zip']};
export function detectInputFormat(bytes,kind){
  if(kind==='bemsZip'){
    if(!bytes.subarray(0,4).equals(Buffer.from('504b0304','hex')))throw new Error('올바른 BEMS ZIP 파일을 선택하세요.');
    return 'zip';
  }
  let format;
  if(bytes.subarray(0,8).equals(Buffer.from('d0cf11e0a1b11ae1','hex')))format='xls';
  else if(bytes[0]===0x50&&bytes[1]===0x4b)format='xlsx';
  else{
    const bom=bytes.subarray(0,2).toString('hex');
    if(!['fffe','feff'].includes(bom)&&bytes.subarray(0,8192).includes(0))throw new Error('지원하지 않는 바이너리 형식입니다. XLS·XLSX·CSV·TSV를 선택하세요.');
    format='text';
  }
  if(['master','sfims','summary'].includes(kind)&&format!=='xlsx')throw new Error('통합시트·SFIMS·전력사용량정리 양식은 수식과 여러 시트를 보존해야 합니다. Excel에서 XLSX로 저장해 주세요. CSV는 양식으로 사용할 수 없습니다.');
  return format;
}
