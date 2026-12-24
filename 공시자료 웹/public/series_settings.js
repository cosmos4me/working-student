// The same validation is used by the browser and the local API.
globalThis.SeriesSettings=(()=>{
  const names={'111':'1파워','112':'2파워','113':'3파워','114':'관악기숙사','411':'연건1','412':'연건2','413':'연건3','414':'연건4','611':'평창1','612':'평창2','811':'시흥1','812':'시흥2'};
  const regions={'1':'관악','4':'연건','6':'평창','8':'시흥'};
  const defaultBuildings=Object.freeze(['43','56','75']);
  const defaultText={nameMap:Object.entries(names).map(([k,v])=>`${k}=${v}`).join('\n'),regionMap:Object.entries(regions).map(([k,v])=>`${k}=${v}`).join('\n'),excludedCodes:'114'};
  const list=text=>String(text).split(/[,\s]+/).filter(Boolean);
  function normalize(mode,input={}){
    if(!input||typeof input!=='object'||Array.isArray(input))throw Error('처리 설정 형식을 확인하세요.');
    if(mode==='bems'){
      const buildings=input.buildings??defaultBuildings;
      if(!Array.isArray(buildings)||!buildings.length||new Set(buildings).size!==buildings.length||buildings.some(b=>typeof b!=='string'||!/^([1-9]\d{0,3})$/.test(b)))throw Error('BEMS 각 칸에 서로 다른 동번호를 입력하세요.');
      return {buildings:[...buildings]};
    }
    const result={};
    for(const [key,defaults,pattern] of [['nameMap',names,/^\d{3}$/],['regionMap',regions,/^\d$/]]){
      const map=input[key]??defaults;
      if(!map||typeof map!=='object'||Array.isArray(map)||Object.keys(map).length<1||Object.keys(map).length>100)throw Error('EVS 이름표는 1~100개가 필요합니다.');
      for(const [code,name] of Object.entries(map))if(!pattern.test(code)||typeof name!=='string'||name.length<1||name.length>40||name.trim()!==name||/[<>:"/\\|?*\x00-\x1f]/.test(name)||name.endsWith('.'))throw Error('EVS 코드 또는 출력 파일 이름을 확인하세요. 장비 코드는 3자리, 지역 코드는 1자리 숫자입니다.');
      result[key]={...map};
    }
    const outputNames=[...Object.values(result.nameMap),...Object.values(result.regionMap)].map(n=>n.toLowerCase());
    if(new Set(outputNames).size!==outputNames.length)throw Error('EVS 장비·지역 출력 이름은 중복될 수 없습니다.');
    const excludedCodes=input.excludedCodes??['114'];
    if(!Array.isArray(excludedCodes)||excludedCodes.length>100||excludedCodes.some(c=>typeof c!=='string'||!/^\d{3}$/.test(c)))throw Error('지역 합계 제외 코드는 3자리 숫자로 입력하세요.');
    return {...result,excludedCodes:[...new Set(excludedCodes)]};
  }
  function mapping(text){
    const result={};
    for(const line of String(text).split(/\r?\n/).filter(s=>s.trim())){
      const match=line.trim().match(/^(\d+)\s*=\s*(.+)$/);
      if(!match)throw Error('이름표는 한 줄에 코드=이름 형태로 입력하세요.');
      if(Object.hasOwn(result,match[1]))throw Error('이름표 코드가 중복됐습니다: '+match[1]);
      result[match[1]]=match[2].trim();
    }
    return result;
  }
  function fromText(mode,fields){return normalize(mode,mode==='bems'?{buildings:fields.buildings.map(b=>String(b).trim())}:{nameMap:mapping(fields.nameMap),regionMap:mapping(fields.regionMap),excludedCodes:list(fields.excludedCodes)});}
  return {normalize,fromText,defaultText,defaultBuildings};
})();
