"""Local web adapter. Calls existing rules and only modifies job-local copies."""
import argparse
import copy
import csv
import json
import os
import re
import sys
import shutil
import hashlib
from decimal import Decimal
from pathlib import Path
from zipfile import ZipFile
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / '공시자료 정리 코드'))
from gas_sfims_pipeline import NS, column, norm, read_sheet
from disclosure_layout import resolve_period, read_header_sheet, project_period, extend_workbook_year, verify_extension


def load(path):
    return json.loads(Path(path).read_text(encoding='utf-8'))


def save(path, value):
    Path(path).write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')


def decimal(value):
    if not re.fullmatch(r'\d{1,12}(?:\.\d{1,9})?', str(value)):
        raise ValueError('별도 수령값은 0 이상의 숫자로 입력하세요.')
    return Decimal(str(value))


def validate_xlsx(path):
    with ZipFile(path) as z:
        info = z.infolist()
        if len(info) > 10000 or sum(i.file_size for i in info) > 250 * 1024 * 1024:
            raise ValueError('엑셀의 압축 해제 크기가 제한을 초과했습니다.')
        if 'xl/workbook.xml' not in z.namelist():
            raise ValueError('정상적인 .xlsx 파일이 아닙니다.')


def validate_period(c):
    sheet = read_sheet(c['outputMaster'], index=4 if c['mode']=='gas' else 3)
    year = c['year']
    layout=resolve_period(sheet['values'],year,c['month'])
    if c['mode']=='gas':
        with ZipFile(c['inputs']['sfims']) as z:
            names=[s.attrib['name'] for s in ET.fromstring(z.read('xl/workbook.xml')).find('m:sheets',NS)]
        if f'{year}년' not in names:
            raise ValueError(f'SFIMS 분배표에 {year}년 시트가 없습니다. 해당 연도 분배표를 등록하세요.')
    return layout


def prepare_year(c):
    index=4 if c['mode']=='gas' else 3
    plan=project_period(read_header_sheet(c['outputMaster'],index)['values'],c['year'],c['month'])
    if not plan['projected']:return
    extend_workbook_year(c['outputMaster'],index,c['year'],c['month'])
    baseline=Path(c['work'])/'year-template.xlsx'
    shutil.copyfile(c['outputMaster'],baseline)
    verify_extension(c['inputs']['master'],baseline,index,plan['extension'])
    save(Path(c['work'])/'year-extension.json',{'extension':plan['extension'],'baselineHash':hashlib.sha256(baseline.read_bytes()).hexdigest()})


def patch_manual(config):
    values = config['manual']
    if not values:
        return
    if config['mode'] == 'electricity':
        p = load(config['calculation'])
        edits = []
        for code, value in values.items():
            item = next(d for d in p['details'] if d['code'] == code)
            match = re.fullmatch(r'C(\d+) 직접연결', item['rule'])
            if not match:
                raise ValueError(f'{code}: 직접 연결 규칙이 달라져 별도값 자동 반영을 중단했습니다.')
            raw_index = int(match[1]) - 3
            j_index = item['row'] - 3
            old = Decimal(str(p['raw_values'][raw_index]))
            assert abs(old - Decimal(str(p['j_values'][j_index]))) < Decimal('.000001')
            new = decimal(value)
            p['raw_values'][raw_index] = float(new)
            p['j_values'][j_index] = float(new)
            item['value'] = float(new)
            edits.append({'code':code,'raw_cell':f'C{int(match[1])}','J_cell':f'J{item["row"]}','original':str(old),'received':str(new)})
        p['raw_total'] = sum(p['raw_values'])
        p['disclosure_total'] = sum(p['j_values'])
        assert abs(p['raw_total'] + p['facility_total'] - p['disclosure_total']) < .000001
        p['manual_overrides'] = edits
        save(config['calculation'], p)
        return
    master = Path(config['outputMaster'])
    sheet = read_sheet(master, index=4)
    layout = resolve_period(sheet['values'],config['year'],config['month'])
    changes = {}
    for r in range(3,222):
        code = norm(sheet['values'].get(f'{layout["buildingColumn"]}{r}'))
        if code in values:
            changes[f'{layout["targetColumn"]}{r}'] = decimal(values[code])
    assert len(changes) == len(values), '별도 수령 동번호를 찾지 못했습니다.'
    found = set()
    def replace(m):
        raw = m[0]
        a = re.search(r'\br="([A-Z]+\d+)"', raw)[1]
        if a not in changes: return raw
        found.add(a)
        opening = re.sub(r'\s+t="[^"]*"','',raw.split('>',1)[0].rstrip('/'))
        return opening + f'><v>{changes[a]}</v></c>'
    xml = re.sub(r'<c\b[^>]*?/>|<c\b[^>]*>.*?</c>',replace,sheet['xml'],flags=re.S)
    assert found == changes.keys()
    temp = master.with_suffix('.manual.tmp')
    with ZipFile(master) as original, ZipFile(temp,'w') as out:
        for info in original.infolist():
            out.writestr(copy.copy(info),xml.encode() if info.filename==sheet['part'] else original.read(info.filename))
    os.replace(temp,master)


def build_report(c):
    month = c['month']; mode = c['mode']
    index = 4 if mode=='gas' else 3
    sheet = read_sheet(c['outputMaster'],index=index)
    v = sheet['values']; layout = resolve_period(v,c['year'],month)
    current_col,prev_col=layout['targetColumn'],layout['previousColumn']
    code_col,name_col=layout['buildingColumn'],layout['nameColumn']
    pending_codes = {'43_2','56_1','303'} - set(c['manual'])
    if mode=='gas':
        plan = load(Path(c['work'])/'plan.json')
        planned = {k:Decimal(x) for k,x in plan['changes'].items()}
        for r in range(3,222):
            planned.setdefault(f'{current_col}{r}',v.get(f'{current_col}{r}'))
        totals = {'raw':float(Decimal(plan['source_total'])),'total':float(Decimal(plan['allocated_total'])),'previousValidated':plan['previous_month_validated_rows']}
        mapping = f'원본 {plan["source_column"]}열 → SFIMS {plan["sfims_input_column"]}/{plan["sfims_output_column"]}열 → 가스 {current_col}열'
    else:
        from electricity_campus_rules import plan_campus_rows
        p = load(c['calculation'])
        values = {d['code']:Decimal(str(p['j_values'][i])) for i,d in enumerate(p['details'])}
        planned = {}
        for r in range(3,222):
            code = norm(v.get(f'{code_col}{r}')) or norm(v.get(f'{name_col}{r}'))
            planned[f'{current_col}{r}'] = values[code]
        planned[f'{current_col}222'] = Decimal(str(p['disclosure_total']))
        lower,_,campus = plan_campus_rows(sheet['tree'],lambda cell:v.get(cell.attrib['r']) if cell is not None else None,c['inputs']['boundary'],month,current_col,prev_col,str(ROOT/'pydeps'),year=c['year'],name_column=name_col)
        planned.update(lower)
        totals = {'raw':p['raw_total'],'facility':p['facility_total'],'total':p['disclosure_total'],'campus':float(Decimal(campus['total'])),'previousValidated':219}
        mapping = f'실제 {month}월 CSV → 전력사용량정리 J열 → 전기 {current_col}열 / 연건 228~233행'
    year_ok = layout['previousYearColumn'] is not None
    previous_year = {}
    if year_ok:
        for r in range(3,222):
            code = norm(v.get(f'{layout["previousYearBuildingColumn"]}{r}')) or norm(v.get(f'{layout["previousYearNameColumn"]}{r}'))
            if code in previous_year: raise ValueError('전년 동기 동번호가 중복됩니다.')
            previous_year[code] = v.get(f'{layout["previousYearColumn"]}{r}')
    rows = []
    data_rows = list(range(3,222)) + (list(range(228,233)) if mode=='electricity' else [])
    for r in data_rows:
        code = norm(v.get(f'{code_col}{r}')) or norm(v.get(f'{name_col}{r}'))
        now = planned.get(f'{current_col}{r}')
        before = v.get(f'{prev_col}{r}')
        year_before = previous_year.get(code) if r<228 else v.get(f'{layout["previousYearColumn"]}{r}') if year_ok else None
        pending = code in pending_codes
        rate_unavailable = pending and mode=='gas'
        def rate(a):return float((now-a)/a) if a is not None and a!=0 and now is not None and not rate_unavailable else None
        monthly = rate(before); yearly = rate(year_before)
        missing = not pending and before is not None and before>0 and now in (None,Decimal(0))
        status = '별도 수령 확인 대기' if pending else '본관 합산' if r==231 else '전월 사용량 누락/0' if missing else '전년 동기 20% 초과' if yearly is not None and abs(yearly)>.2 else '전년값 0' if year_before==0 and now and not pending else '일반'
        rows.append({'row':r,'code':code,'name':str(v.get(f'{name_col}{r}') or code),'campus':'연건' if r>=228 else '관악','previous':float(before) if before is not None else None,'current':float(now) if now is not None else None,'previousYear':float(year_before) if year_before is not None else None,'monthlyRate':monthly,'yearlyRate':yearly,'missing':missing,'pending':pending,'rateUnavailable':rate_unavailable,'status':status})
    report = {'year':c['year'],'month':month,'mode':mode,'targetColumn':current_col,'targetSheet':sheet['name'],'mapping':mapping,'totals':totals,'yearComparisonAvailable':year_ok,'rows':rows,'pending':[r for r in rows if r['pending']],'missing':[r for r in rows if r['missing']],'monthlyLarge':[r for r in rows if r['monthlyRate'] is not None and abs(r['monthlyRate'])>.2],'yearlyLarge':[r for r in rows if r['yearlyRate'] is not None and abs(r['yearlyRate'])>.2],'yearZero':[r for r in rows if not r['pending'] and r['previousYear']==0 and r['current'] is not None and r['current']>0]}
    report['layout']=layout
    extension_path=Path(c['work'])/'year-extension.json'
    if extension_path.exists():report['yearExtension']=load(extension_path)['extension']
    save(Path(c['work'])/'review.json',report)
    with (Path(c['work'])/'comparison.csv').open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.writer(f);w.writerow(['캠퍼스','동번호','건물명','전월 사용량','당월 사용량','전월 증감률(%)','전년 동월 사용량','전년 동기 증감률(%)','확인 상태'])
        for r in rows:w.writerow([r['campus'],r['code'].replace('_','-'),r['name'],r['previous'],r['current'],round(r['monthlyRate']*100,2) if r['monthlyRate'] is not None else '',r['previousYear'],round(r['yearlyRate']*100,2) if r['yearlyRate'] is not None else '',r['status']])
    return report


def verify_scope(c):
    index=4 if c['mode']=='gas' else 3
    comparison_master=c['inputs']['master']
    extension_path=Path(c['work'])/'year-extension.json'
    extension=None
    if extension_path.exists():
        audit=load(extension_path);extension=audit['extension'];baseline=Path(c['work'])/'year-template.xlsx'
        assert hashlib.sha256(baseline.read_bytes()).hexdigest()==audit['baselineHash'], '확장 기준 사본이 변경됐습니다.'
        verify_extension(c['inputs']['master'],baseline,index,extension)
        comparison_master=baseline
    original = read_sheet(comparison_master,index=index)
    saved = read_sheet(c['outputMaster'],index=index)
    layout=resolve_period(original['values'],c['year'],c['month'])
    assert resolve_period(saved['values'],c['year'],c['month'])==layout, '연도·월 헤더가 변경됐습니다.'
    col = layout['targetColumn']
    rows=set(range(3,223)) | (set(range(228,234)) if c['mode']=='electricity' else set())
    allowed={f'{col}{r}' for r in rows}
    a={k:ET.tostring(x) for k,x in original['cells'].items()};b={k:ET.tostring(x) for k,x in saved['cells'].items()}
    assert a.keys()==b.keys(), '셀 구조가 변경됐습니다.'
    assert all(a[k]==b[k] for k in a if k not in allowed), '지정 월 외의 셀이 변경됐습니다.'
    with ZipFile(comparison_master) as old,ZipFile(c['outputMaster']) as new:
        assert old.namelist()==new.namelist()
        assert new.testzip() is None
        changed=[n for n in old.namelist() if old.read(n)!=new.read(n)]
        parts={saved['part']} | ({'xl/styles.xml'} if c['mode']=='electricity' else set())
        assert set(changed)<=parts, '다른 시트가 변경됐습니다.'
        if 'xl/styles.xml' in changed:
            ox=ET.fromstring(old.read('xl/styles.xml')).find('m:cellXfs',NS);nx=ET.fromstring(new.read('xl/styles.xml')).find('m:cellXfs',NS)
            assert len(nx)>=len(ox) and all(ET.tostring(x)==ET.tostring(y) for x,y in zip(ox,nx)), '기존 공유 서식이 변경됐습니다.'
    report=load(Path(c['work'])/'review.json')
    for row in report['rows']:
        if row['pending'] and c['mode']=='gas':continue
        actual=saved['values'].get(f'{col}{row["row"]}')
        expected=row['current']
        assert actual is None if expected is None else actual is not None and abs(actual-Decimal(str(expected)))<Decimal('.000001')
    return {'verified':True,'targetColumn':col,'changedParts':changed,'otherMonthsPreserved':True,'otherSheetsPreserved':True,'yearExtension':extension}


if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('action',choices=['validate','manual','review','verify','verify-combined','layout']);p.add_argument('config',nargs='?')
    p.add_argument('--master');p.add_argument('--mode',choices=['gas','electricity']);p.add_argument('--year',type=int);p.add_argument('--month',type=int)
    a=p.parse_args()
    if a.action=='layout':
        if not a.master or not a.mode or a.year is None or a.month is None:p.error('layout requires --master --mode --year --month')
        try:
            sheet=read_header_sheet(a.master,4 if a.mode=='gas' else 3)
            result={'valid':True,'sheet':sheet['name'],**project_period(sheet['values'],a.year,a.month)}
        except (ValueError,IndexError,KeyError) as e:result={'valid':False,'error':str(e)}
        print(json.dumps(result,ensure_ascii=True));raise SystemExit(0)
    if not a.config:p.error('config path required')
    c=load(a.config)
    if a.action=='validate':
        for role,file in c['inputs'].items():
            if role in {'master','sfims','summary'}:validate_xlsx(file)
        prepare_year(c)
        validate_period(c)
        result={'valid':True}
    elif a.action=='manual':patch_manual(c);result={'manualValues':len(c['manual'])}
    elif a.action=='review':
        r=build_report(c);result={'rows':len(r['rows']),'total':r['totals']['total'],'yearlyLarge':len(r['yearlyLarge'])}
    elif a.action=='verify-combined':
        gas=load(c['children']['gas']);electricity=load(c['children']['electricity'])
        assert Path(gas['inputs']['master']).resolve()==Path(c['inputs']['master']).resolve()
        assert Path(electricity['inputs']['master']).resolve()==Path(gas['outputMaster']).resolve()
        assert Path(electricity['outputMaster']).resolve()==Path(c['outputMaster']).resolve()
        g=verify_scope(gas);e=verify_scope(electricity)
        result={'verified':True,'combined':True,'gas':g,'electricity':e,'otherMonthsPreserved':True,'otherSheetsPreserved':True}
        save(Path(c['work'])/'scope_verification.json',result)
    else:result=verify_scope(c);save(Path(c['work'])/'scope_verification.json',result)
    print(json.dumps(result,ensure_ascii=True))
