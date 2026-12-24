"""Locate annual building/month columns from the selected worksheet's headers."""
import posixpath
import re
import copy
import html
import os
from pathlib import Path
import xml.etree.ElementTree as ET
from xml.parsers import expat
from zipfile import ZipFile

NS={'m':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}


def column_number(label):
    n=0
    for c in label:n=n*26+ord(c)-64
    return n


def column_label(n):
    out=''
    while n:n,r=divmod(n-1,26);out=chr(65+r)+out
    return out


def header_blocks(values):
    years=[];headers={}
    for address,value in values.items():
        match=re.fullmatch(r'([A-Z]+)([12])',address)
        if not match or value is None:continue
        col=column_number(match[1])
        if match[2]=='2':headers[col]=(match[1],str(value).strip())
        else:
            found=set(re.findall(r'(?<!\d)(2\d{3})(?!\d)',str(value)))
            if len(found)>1:raise ValueError(f'{address}: 연도 헤더가 모호합니다.')
            if found:years.append((col,int(next(iter(found)))))
    years.sort()
    if len({y for _,y in years})!=len(years):raise ValueError('통합시트의 연도 헤더가 중복됩니다.')
    blocks={}
    for i,(start,year) in enumerate(years):
        end=years[i+1][0] if i+1<len(years) else max(headers,default=start)+1
        months={}
        for col,(label,text) in headers.items():
            if not start<=col<end:continue
            m=re.fullmatch(r'(0?[1-9]|1[0-2])\s*월',text)
            if not m:continue
            month=int(m[1])
            if month in months:raise ValueError(f'{year}년 {month}월 헤더가 중복됩니다.')
            months[month]=label
        if not months:continue
        first=min(column_number(c) for c in months.values())
        identity=[(label,re.sub(r'[\s.]','',text).lower()) for col,(label,text) in headers.items() if start-1<=col<first]
        code=[label for label,text in identity if text in {'동no','동번호','건물번호'}]
        name=[label for label,text in identity if text=='건물명']
        if len(code)!=1 or len(name)!=1:raise ValueError(f'{year}년 동번호·건물명 헤더를 하나씩 확인할 수 없습니다.')
        blocks[year]={'months':months,'buildingColumn':code[0],'nameColumn':name[0]}
    return blocks


def resolve_period(values,year,month):
    year=int(year);month=int(month)
    if not 1<=month<=12:raise ValueError('사용월은 1~12월이어야 합니다.')
    blocks=header_blocks(values)
    if year not in blocks:raise ValueError(f'통합시트에 {year}년 영역이 없습니다. 해당 연도·월 헤더가 있는 양식을 등록하세요.')
    block=blocks[year]
    if month not in block['months']:raise ValueError(f'통합시트에 {year}년 {month}월 열이 없습니다.')
    previous_year,previous_month=(year,month-1) if month>1 else (year-1,12)
    previous=blocks.get(previous_year)
    if previous is None or previous_month not in previous['months']:
        raise ValueError(f'전월 검증에 필요한 {previous_year}년 {previous_month}월 열이 없습니다.')
    annual=blocks.get(year-1)
    annual_column=annual['months'].get(month) if annual else None
    return {'year':year,'month':month,'targetColumn':block['months'][month],
            'buildingColumn':block['buildingColumn'],'nameColumn':block['nameColumn'],
            'previousColumn':previous['months'][previous_month],
            'previousBuildingColumn':previous['buildingColumn'],'previousNameColumn':previous['nameColumn'],
            'previousYearColumn':annual_column,
            'previousYearBuildingColumn':annual['buildingColumn'] if annual_column else None,
            'previousYearNameColumn':annual['nameColumn'] if annual_column else None,
            'availableYears':sorted(blocks)}


def project_period(values,year,month):
    """Predict only verified, consecutive future annual blocks; never old gaps."""
    blocks=header_blocks(values);year=int(year)
    if year in blocks:return dict(resolve_period(values,year,month),projected=False)
    if not blocks:raise ValueError('확장 기준이 되는 연도 영역이 없습니다.')
    latest=max(blocks)
    if year<=latest:raise ValueError(f'{year}년 영역이 없습니다. 과거의 누락 영역은 자동으로 덮어쓰지 않습니다.')
    if year-latest>10:raise ValueError('한 번에 최대 10개 연도까지 확장할 수 있습니다.')
    if latest-1 not in blocks:raise ValueError('연속된 두 연도의 배치가 있어야 확장 간격을 검증할 수 있습니다.')
    start=column_number(blocks[latest]['buildingColumn'])
    previous=column_number(blocks[latest-1]['buildingColumn'])
    width=start-previous
    if width!=16:raise ValueError(f'최근 연도 간격이 {width}열입니다. 16열 양식 확인이 필요합니다.')
    for period in [latest-1,latest]:
        block=blocks[period];base=column_number(block['buildingColumn'])
        if column_number(block['nameColumn'])!=base+1 or any(column_number(block['months'].get(m,'A'))!=base+1+m for m in range(1,13)):
            raise ValueError(f'{period}년의 동번호·건물명·12개월 배치가 확장 기준과 다릅니다.')
    if str(values.get(f'{column_label(start+14)}2','')).strip()!='합계' or '원단위' not in str(values.get(f'{column_label(start+15)}2','')):
        raise ValueError('연간 합계·원단위 헤더가 없어 16열 영역을 확정할 수 없습니다.')
    expanded=dict(values)
    for new_year in range(latest+1,year+1):
        offset=width*(new_year-latest)
        for address,value in values.items():
            match=re.fullmatch(r'([A-Z]+)([12])',address)
            if not match:continue
            col=column_number(match[1])
            if start<=col<start+width:
                if match[2]=='1' and value is not None:value=re.sub(rf'(?<!\d){latest}(?!\d)',str(new_year),str(value))
                expanded[f'{column_label(col+offset)}{match[2]}']=value
    result=resolve_period(expanded,year,month)
    result.update(projected=True,extension={'fromYear':latest,'toYear':year,'width':width,
                  'sourceStart':column_label(start),'sourceEnd':column_label(start+width-1),
                  'newStart':column_label(start+width),'newEnd':column_label(start+width*(year-latest+1)-1)})
    return result


def read_header_sheet(path,index):
    """Read header values from one sheet; never import other worksheet data."""
    with ZipFile(path) as z:
        sheet=ET.fromstring(z.read('xl/workbook.xml')).find('m:sheets',NS)[index]
        rid=sheet.attrib['{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id']
        target=next(r.attrib['Target'] for r in ET.fromstring(z.read('xl/_rels/workbook.xml.rels')) if r.attrib['Id']==rid)
        part=target.lstrip('/') if target.startswith('/') else posixpath.normpath('xl/'+target)
        strings=[''.join(t.text or '' for t in node.findall('.//m:t',NS)) for node in ET.fromstring(z.read('xl/sharedStrings.xml'))] if 'xl/sharedStrings.xml' in z.namelist() else []
        tree=ET.fromstring(z.read(part))
    values={}
    for row in tree.findall('m:sheetData/m:row',NS):
        if row.attrib['r'] not in {'1','2'}:continue
        for cell in row:
            value=cell.findtext('m:v',namespaces=NS)
            if cell.attrib.get('t')=='s':value=strings[int(value)] if value is not None else None
            elif cell.attrib.get('t')=='inlineStr':value=''.join(t.text or '' for t in cell.findall('.//m:t',NS))
            values[cell.attrib['r']]=value
    return {'name':sheet.attrib['name'],'part':part,'values':values}


def verify_extension(before_path,after_path,index,extension):
    from gas_sfims_pipeline import read_sheet
    before=read_sheet(before_path,index=index);after=read_sheet(after_path,index=index)
    first,last=map(column_number,[extension['newStart'],extension['newEnd']])
    def inside(address):return first<=column_number(re.match('[A-Z]+',address)[0])<=last
    for address,cell in before['cells'].items():
        if inside(address):
            if before['values'].get(address) is not None or address in before['formulas']:
                raise ValueError(f'새 연도 예정 영역 {address}에 기존 데이터가 있습니다.')
        elif address not in after['cells'] or ET.tostring(cell)!=ET.tostring(after['cells'][address]):
            raise ValueError(f'기존 연도 셀이 변경됐습니다: {address}')
    if any(not inside(a) for a in after['cells'].keys()-before['cells'].keys()):raise ValueError('새 연도 범위 밖에 셀이 추가됐습니다.')
    def old_merges(sheet):
        result=set()
        for item in sheet['tree'].findall('m:mergeCells/m:mergeCell',NS):
            ref=item.attrib['ref'];ends=ref.split(':');lo,hi=[column_number(re.match('[A-Z]+',a)[0]) for a in [ends[0],ends[-1]]]
            if hi<first or lo>last:result.add(ref)
        return result
    if old_merges(before)!=old_merges(after):raise ValueError('기존 연도의 병합 영역이 변경됐습니다.')
    with ZipFile(before_path) as old,ZipFile(after_path) as new:
        if old.namelist()!=new.namelist() or new.testzip() is not None:raise ValueError('확장 후 파일 구성이 달라졌습니다.')
        if any(old.read(n)!=new.read(n) for n in old.namelist() if n!=before['part']):raise ValueError('확장 중 다른 시트가 변경됐습니다.')
    for year in range(extension['fromYear']+1,extension['toYear']+1):
        block=header_blocks(after['values'])[year]
        for col in block['months'].values():
            for row in list(range(3,222))+list(range(228,233)):
                if after['values'].get(f'{col}{row}') is not None:raise ValueError('새 연도에 과거 사용량이 복사됐습니다.')
    return True


def extend_workbook_year(path,index,year,month):
    """Append annual formatting on the job copy; old cells/package parts survive."""
    from gas_sfims_pipeline import read_sheet
    sheet=read_sheet(path,index=index);plan=project_period(sheet['values'],year,month)
    if not plan['projected']:return plan
    ext=plan['extension'];start=column_number(ext['sourceStart']);width=ext['width']
    first,last=map(column_number,[ext['newStart'],ext['newEnd']])
    for address,value in sheet['values'].items():
        col=column_number(re.match('[A-Z]+',address)[0])
        if first<=col<=last and (value is not None or address in sheet['formulas']):
            raise ValueError(f'새 연도 영역 {address}에 기존 데이터가 있어 확장을 중단했습니다.')
    if any(child.tag!='{'+NS['m']+'}c' for row in sheet['tree'].findall('m:sheetData/m:row',NS) for child in row):
        raise ValueError('행에 추가 확장 정보가 있어 양식 확인이 필요합니다.')
    def translate(text,offset):
        def move(m):
            n=column_number(m[2]);return m[1]+(column_label(n+offset) if start<=n<start+width else m[2])+m[3]
        return re.sub(r'(?<![A-Za-z0-9_])(\$?)([A-Z]{1,3})(\$?\d+)(?![A-Za-z0-9_])',move,text)
    def clone(raw,col,row,new_year):
        offset=width*(new_year-ext['fromYear']);address=f'{column_label(col)}{row}'
        opening=re.sub(r'\br="[^"]+"',f'r="{column_label(col+offset)}{row}"',raw.split('>',1)[0].rstrip('/'))
        value=sheet['values'].get(address);formula=sheet['formulas'].get(address)
        if row in [1,227] and isinstance(value,str) and re.search(rf'(?<!\d){ext["fromYear"]}(?!\d)',value):
            text=re.sub(rf'(?<!\d){ext["fromYear"]}(?!\d)',str(new_year),value)
            opening=re.sub(r'\s+t="[^"]*"','',opening)
            return opening+' t="inlineStr"><is><t xml:space="preserve">'+html.escape(text,quote=False)+'</t></is></c>'
        if row<=2 or row==227 or col<start+2:
            result=re.sub(r'\br="[^"]+"',f'r="{column_label(col+offset)}{row}"',raw,count=1)
            if formula:result=re.sub(r'<f\b[^>]*?/>|<f\b[^>]*>.*?</f>','<f>'+html.escape(translate(formula.lstrip('='),offset),quote=False)+'</f>',result,flags=re.S)
            return result
        opening=re.sub(r'\s+t="[^"]*"','',opening)
        usage_cell=start+2<=col<=start+13 and (3<=row<=221 or 228<=row<=232)
        if formula and not usage_cell:
            return opening+'><f>'+html.escape(translate(formula.lstrip('='),offset),quote=False)+'</f><v>0</v></c>'
        return opening+'/>'
    def row_update(m):
        raw=m[0];row=int(re.search(r'\br="(\d+)"',raw)[1]);cells=[];source={}
        for cell in re.finditer(r'<c\b[^>]*?/>|<c\b[^>]*>.*?</c>',raw,re.S):
            col=column_number(re.search(r'\br="([A-Z]+)\d+"',cell[0])[1])
            if not first<=col<=last:cells.append((col,cell[0]))
            if start<=col<start+width:source[col]=cell[0]
        if 3<=row<=222 or 228<=row<=233:
            for col in range(start+2,start+14):
                if col not in source:
                    style=sheet['cells'].get(f'{column_label(start+2)}{row}')
                    attr=f' s="{style.attrib.get("s","0")}"' if style is not None else ''
                    source[col]=f'<c r="{column_label(col)}{row}"{attr}/>'
        for new_year in range(ext['fromYear']+1,ext['toYear']+1):
            offset=width*(new_year-ext['fromYear'])
            cells.extend((col+offset,clone(cell,col,row,new_year)) for col,cell in source.items())
        cells.sort(key=lambda x:x[0]);opening=raw.split('>',1)[0]
        if cells:opening=re.sub(r'\bspans="[^"]*"',f'spans="{cells[0][0]}:{cells[-1][0]}"',opening)
        return opening+'>'+''.join(cell for _,cell in cells)+'</row>'
    updated=re.sub(r'<row\b[^>]*>.*?</row>',row_update,sheet['xml'],flags=re.S)
    def merges(m):
        raw=m[0];kept=[];source=[]
        for item in re.finditer(r'<mergeCell\b[^>]*/>',raw):
            ref=re.search(r'\bref="([^"]+)"',item[0])[1];ends=ref.split(':');lo,hi=[column_number(re.match('[A-Z]+',a)[0]) for a in [ends[0],ends[-1]]]
            if lo<=last and hi>=first:
                if not first<=lo<=hi<=last:raise ValueError('새 연도 영역과 겹치는 병합 범위를 확인해야 합니다.')
            else:kept.append(item[0])
            if start<=lo<=hi<start+width:source.append(ref)
        for new_year in range(ext['fromYear']+1,ext['toYear']+1):
            offset=width*(new_year-ext['fromYear']);kept.extend(f'<mergeCell ref="{translate(ref,offset)}"/>' for ref in source)
        opening=re.sub(r'\bcount="\d+"',f'count="{len(kept)}"',raw.split('>',1)[0])
        return opening+'>'+''.join(kept)+'</mergeCells>'
    updated=re.sub(r'<mergeCells\b[^>]*>.*?</mergeCells>',merges,updated,flags=re.S)
    def widths(m):
        cols=[ET.fromstring(x[0]) for x in re.finditer(r'<col\b[^>]*/>',m[0])];result=[]
        for item in cols:
            lo,hi=int(item.attrib['min']),int(item.attrib['max'])
            if lo<first:
                attrs=dict(item.attrib,min=str(lo),max=str(min(hi,first-1)))
                if int(attrs['min'])<=int(attrs['max']):result.append(attrs)
            if hi>last:
                attrs=dict(item.attrib,min=str(max(lo,last+1)),max=str(hi))
                if int(attrs['min'])<=int(attrs['max']):result.append(attrs)
        for new_year in range(ext['fromYear']+1,ext['toYear']+1):
            offset=width*(new_year-ext['fromYear'])
            for col in range(start,start+width):
                old=next((x for x in cols if int(x.attrib['min'])<=col<=int(x.attrib['max'])),None)
                attrs=dict(old.attrib) if old is not None else {}
                attrs.update(min=str(col+offset),max=str(col+offset));result.append(attrs)
        result.sort(key=lambda a:int(a['min']))
        return '<cols>'+''.join('<col '+' '.join(f'{k}="{v}"' for k,v in a.items())+'/>' for a in result)+'</cols>'
    updated=re.sub(r'<cols\b[^>]*>.*?</cols>',widths,updated,flags=re.S)
    def dimension(m):
        ref=re.search(r'\bref="([^"]+)"',m[0])[1];ends=ref.split(':');end=re.fullmatch(r'([A-Z]+)(\d+)',ends[-1])
        return m[0].replace(ref,ends[0]+':'+column_label(max(last,column_number(end[1])))+end[2])
    updated=re.sub(r'<dimension\b[^>]*/>',dimension,updated,count=1)
    if re.search(r'<sheetCalcPr\b',updated):
        def recalc(m):
            raw=m[0]
            if 'fullCalcOnLoad=' in raw:return re.sub(r'fullCalcOnLoad="[^"]*"','fullCalcOnLoad="1"',raw)
            return raw.replace('/>',' fullCalcOnLoad="1"/>')
        updated=re.sub(r'<sheetCalcPr\b[^>]*/>',recalc,updated,count=1)
    else:
        following={'conditionalFormatting','dataValidations','hyperlinks','printOptions','pageMargins','pageSetup','headerFooter','rowBreaks','colBreaks','customProperties','cellWatches','ignoredErrors','smartTags','drawing','legacyDrawing','picture','oleObjects','controls','webPublishItems','tableParts','extLst'}
        parser=expat.ParserCreate();depth=0;positions=[]
        def start_element(name,attrs):
            nonlocal depth
            if depth==1 and name.split(':')[-1] in following:positions.append(parser.CurrentByteIndex)
            depth+=1
        def end_element(name):
            nonlocal depth
            depth-=1
            if depth==0:positions.append(parser.CurrentByteIndex)
        parser.StartElementHandler=start_element;parser.EndElementHandler=end_element
        encoded=updated.encode('utf-8');parser.Parse(encoded,True)
        if not positions:raise ValueError('시트 재계산 설정 위치를 찾지 못했습니다.')
        insertion=len(encoded[:min(positions)].decode('utf-8'))
        updated=updated[:insertion]+'<sheetCalcPr fullCalcOnLoad="1"/>'+updated[insertion:]
    ET.fromstring(updated)
    path=Path(path);temporary=path.with_suffix('.year.tmp')
    try:
        with ZipFile(path) as source,ZipFile(temporary,'w') as out:
            for info in source.infolist():out.writestr(copy.copy(info),updated.encode('utf-8') if info.filename==sheet['part'] else source.read(info.filename))
        verify_extension(path,temporary,index,ext)
        actual=resolve_period(read_header_sheet(temporary,index)['values'],year,month)
        if actual['targetColumn']!=plan['targetColumn']:raise ValueError('확장 위치가 예상 열과 다릅니다.')
        os.replace(temporary,path)
    finally:
        if temporary.exists():temporary.unlink()
    return plan
