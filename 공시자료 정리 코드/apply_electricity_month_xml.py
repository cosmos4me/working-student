"""Match Sheet1 G/J to only the fourth integrated worksheet CZ/month column."""
import argparse
import copy
import os
import posixpath
import re
import tempfile
from decimal import Decimal
from pathlib import Path
from zipfile import ZipFile
import xml.etree.ElementTree as E
import json
from clear_electricity_month_color import remove_month_coloring
from electricity_campus_rules import plan_campus_rows
from disclosure_layout import resolve_period

NS={'m':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
parser=argparse.ArgumentParser()
parser.add_argument('summary')
parser.add_argument('integrated')
parser.add_argument('--month',type=int,default=9)
parser.add_argument('--year',type=int,default=2026)
parser.add_argument('--boundary-input',required=True,help='시설지원과 .xls: 228~233행을 빠뜨리지 않도록 필수 입력')
parser.add_argument('--xls-deps')
parser.add_argument('--apply',action='store_true')
args=parser.parse_args()
assert 1<=args.month<=12
def col_name(index):
    result=''
    while index:index,r=divmod(index-1,26);result=chr(65+r)+result
    return result
def norm(v):
    s=str(v or '').strip().replace('-','_')
    return re.sub(r'\.0$','',s)
def sheet_info(z,index=None,name=None):
    sheets=E.fromstring(z.read('xl/workbook.xml')).find('m:sheets',NS)
    sheet=next(s for s in sheets if s.attrib['name']==name) if name else sheets[index]
    rid=sheet.attrib['{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id']
    rels=E.fromstring(z.read('xl/_rels/workbook.xml.rels'))
    p=next(r.attrib['Target'] for r in rels if r.attrib['Id']==rid)
    return sheet.attrib['name'],p.lstrip('/') if p.startswith('/') else posixpath.normpath(posixpath.join('xl',p))
def shared(z):
    return [''.join(t.text or '' for t in n.findall('.//m:t',NS)) for n in E.fromstring(z.read('xl/sharedStrings.xml'))] if 'xl/sharedStrings.xml' in z.namelist() else []
def value(c,strings):
    if c is None:return None
    if c.attrib.get('t')=='inlineStr':return ''.join(t.text or '' for t in c.findall('.//m:t',NS))
    v=c.find('m:v',NS)
    if v is None:return None
    return strings[int(v.text)] if c.attrib.get('t')=='s' else v.text

source={}
with ZipFile(args.summary) as z:
    _,part=sheet_info(z,name='Sheet1');s=shared(z)
    for row in E.fromstring(z.read(part)).findall('m:sheetData/m:row',NS):
        r=int(row.attrib['r'])
        if not 3<=r<=221:continue
        cells={re.sub(r'\d+','',c.attrib['r']):c for c in row}
        code=norm(value(cells.get('G'),s));v=value(cells.get('J'),s)
        if not code:continue
        assert code not in source,('Duplicate source code',code)
        assert v is not None,('Missing J value',code)
        source[code]=Decimal(v)
    source_total=Decimal(value(E.fromstring(z.read(part)).find('.//m:c[@r="J222"]',NS),s))
    assert abs(sum(source.values())-source_total)<Decimal('0.000001')

with ZipFile(args.integrated) as z:
    name,part=sheet_info(z,index=3);s=shared(z)
    assert name.startswith('04.') and '전기' in name,name
    original=z.read(part).decode('utf-8');tree=E.fromstring(original)
    headers={c.attrib['r']:value(c,s) for row in tree.findall('m:sheetData/m:row',NS) if row.attrib['r'] in {'1','2'} for c in row}
    layout=resolve_period(headers,args.year,args.month)
    target_col,previous_col=layout['targetColumn'],layout['previousColumn']
    changes={};styles={};matched=set();target_codes={}
    for row in tree.findall('m:sheetData/m:row',NS):
        r=int(row.attrib['r'])
        if not 3<=r<=221:continue
        cells={re.sub(r'\d+','',c.attrib['r']):c for c in row}
        code=norm(value(cells.get(layout['buildingColumn']),s))
        # ESS rows use the building name because their building-code cell is blank.
        if not code:code=norm(value(cells.get(layout['nameColumn']),s))
        if code in source:
            assert code not in matched,('Duplicate target code',code)
            address=f'{target_col}{r}';changes[address]=source[code];matched.add(code);target_codes[address]=code
            assert target_col in cells,('Target cell missing',address)
            styles[address]=cells[previous_col].attrib.get('s','0')
    assert matched==source.keys(),('Unmatched source codes',source.keys()-matched)
    changes[f'{target_col}222']=source_total
    lower_changes,lower_styles,campus_report=plan_campus_rows(tree,lambda c:value(c,s),args.boundary_input,args.month,target_col,previous_col,args.xls_deps,year=args.year,name_column=layout['nameColumn'])
    changes.update(lower_changes);styles.update(lower_styles)
    planned_missing=[];large_changes=[]
    for row in tree.findall('m:sheetData/m:row',NS):
        r=int(row.attrib['r'])
        if not (3<=r<=221 or 228<=r<=232):continue
        if args.month==1:continue
        cells={re.sub(r'\d+','',c.attrib['r']):c for c in row}
        code=norm(value(cells.get(layout['buildingColumn']),s)) or norm(value(cells.get(layout['nameColumn']),s))
        old=value(cells.get(previous_col),s)
        new=changes.get(f'{target_col}{r}')
        if old is None or Decimal(old)==0:continue
        previous=Decimal(old)
        item={'row':r,'code':code,'previous':str(previous),'current':str(new) if new is not None else None}
        if previous>0 and new in (None,Decimal(0)):planned_missing.append(item)
        if new is not None:
            rate=(new-previous)/previous*100
            if abs(rate)>20:large_changes.append(dict(item,rate_pct=float(rate)))
    print('sheet=',name,'column=',target_col,'matched=',len(matched),'source_total=',source_total)
    print('samples',[(target_codes[a],str(v)) for a,v in list(changes.items())[:12]])
    print(json.dumps({'campus':campus_report,'previous_nonzero_now_empty_or_zero':planned_missing,'change_over20_count':len(large_changes),'change_over20':large_changes,'separate_received_codes':{c:str(source.get(c)) for c in ['43_2','56_1','303']}},ensure_ascii=False))
    if not args.apply:raise SystemExit(0)
    found=set()
    def replace_cell(match):
        raw=match.group();address=re.search(r'\br="([A-Z]+\d+)"',raw).group(1)
        if address not in changes:return raw
        found.add(address)
        opening=raw.split('>',1)[0].rstrip('/')
        opening=re.sub(r'\s+t="[^"]*"','',opening)
        if address in styles:
            opening=re.sub(r'\s+s="[^"]*"','',opening)+f' s="{styles[address]}"'
        # Retain the existing total formula, and update its cached value only.
        if changes[address] is None:return opening+'/>'
        formula=re.search(r'<f\b[^>]*?/>|<f\b[^>]*>.*?</f>',raw,flags=re.S) if address in (f'{target_col}222',f'{target_col}233') else None
        return opening+'>'+(formula.group() if formula else '')+f'<v>{changes[address]}</v></c>'
    updated=re.sub(r'<c\b[^>]*?/>|<c\b[^>]*>.*?</c>',replace_cell,original,flags=re.S)
    assert found==changes.keys(),changes.keys()-found
    updated,style_xml=remove_month_coloring(updated,z.read('xl/styles.xml').decode('utf-8'),target_col)
    result=E.fromstring(updated)
    before={c.attrib['r']:E.tostring(c) for c in tree.findall('.//m:sheetData/m:row/m:c',NS)}
    after={c.attrib['r']:E.tostring(c) for c in result.findall('.//m:sheetData/m:row/m:c',NS)}
    assert before.keys()==after.keys()
    assert all(before[a]==after[a] for a in before if a not in changes),'Other cells changed'
    for row in result.findall('m:sheetData/m:row',NS):
        assert all(re.sub('[A-Z]','',c.attrib['r'])==row.attrib['r'] for c in row)
    path=Path(args.integrated)
    fd,temp=tempfile.mkstemp(suffix='.xlsx',dir=path.parent);os.close(fd)
    try:
        with ZipFile(temp,'w') as out:
            for info in z.infolist():
                raw=updated.encode('utf-8') if info.filename==part else style_xml.encode('utf-8') if info.filename=='xl/styles.xml' else z.read(info.filename)
                out.writestr(copy.copy(info),raw)
        with ZipFile(temp) as out:
            assert out.testzip() is None
            assert set(n for n in z.namelist() if out.read(n)!=z.read(n))<={part,'xl/styles.xml'}
            saved=E.fromstring(out.read(part))
            for address,v in changes.items():
                actual=value(saved.find(f'.//m:c[@r="{address}"]',NS),s)
                assert (actual is None if v is None else Decimal(actual)==v),(address,actual,v)
    except Exception:
        os.unlink(temp);raise
try:os.replace(temp,args.integrated)
except Exception:os.unlink(temp);raise
print(f'SAVED; verified all building and 228~233 campus values in fourth worksheet {target_col}; no month data coloring')
