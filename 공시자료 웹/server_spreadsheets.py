"""Server-side spreadsheet operations without the workstation-only renderer.

Existing templates are patched by the same OOXML-preserving verifier. The public
formulas engine independently checks SFIMS formulas and review rate formulas.
"""
import argparse
import copy
import json
import math
import re
import runpy
import sys
from functools import lru_cache
from pathlib import Path
from zipfile import ZipFile
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape
import formulas
import numpy as np
from openpyxl import Workbook,load_workbook
from openpyxl.styles import Font,PatternFill,Alignment
from openpyxl.worksheet.table import Table,TableStyleInfo
from openpyxl.utils.cell import range_boundaries,get_column_letter

ROOT=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(ROOT/'공시자료 정리 코드'))
from gas_sfims_pipeline import read_sheet


@lru_cache(maxsize=512)
def compiled_formula(expression):
    return formulas.Parser().ast(expression)[1].compile()


def excel_value(expression,values):
    function=compiled_formula(expression)
    def argument(address):
        if not re.fullmatch(r'\$?[A-Z]+\$?\d+(?::\$?[A-Z]+\$?\d+)?',address):raise ValueError('Unsupported formula reference: '+address)
        low_col,low_row,high_col,high_row=range_boundaries(address.replace('$',''))
        if (high_col-low_col+1)*(high_row-low_row+1)>10000:raise ValueError('Formula range is too large')
        result=[]
        for row in range(low_row,high_row+1):
            result.append([values[f'{get_column_letter(col)}{row}'] for col in range(low_col,high_col+1)])
        return np.asarray(result,dtype=object)
    result=np.asarray(function(*[argument(address) for address in function.inputs]))
    if result.size!=1:raise ValueError('Expected one formula result')
    value=result.reshape(-1)[0]
    return value.item() if hasattr(value,'item') else value


def close(actual,expected,label):
    if isinstance(actual,bool) or not isinstance(actual,(int,float)) or not math.isfinite(float(actual)) or not math.isclose(float(actual),float(expected),rel_tol=0,abs_tol=1e-6):raise ValueError(f'{label}: {actual!r} != {expected!r}')


def verify_gas(work,after=False):
    work=Path(work);plan=json.loads((work/'plan.json').read_text(encoding='utf-8'))
    if after:
        saved=read_sheet(work/'gas_after.xlsx',index=0)
        for address,value in plan['changes'].items():close(float(saved['values'][address]),float(value),address)
        return {'savedCells':len(plan['changes']),'verified':True}
    inputs={}
    for item in plan['build']:
        inputs[f'C{item["row"]}']=item['area'];inputs[f'{item["input_col"]}{item["row"]}']=item['input']
    for item in plan['build']:
        # The planner has already rejected everything outside arithmetic/SUM.
        actual=excel_value(item['formula'],inputs);close(actual,item['expected'],item['code'])
    report={'validated':len(plan['build']),'source_total':plan['source_total'],'fingerprint':plan['fingerprint'],'engine':'formulas-1.3.4'}
    (work/'artifact_check.json').write_text(json.dumps(report),encoding='utf-8')
    return report


def write_electricity(reference,calculation,output):
    data=json.loads(Path(calculation).read_text(encoding='utf-8'))
    if (len(data['raw_values']),len(data['facility_values']),len(data['j_values']))!=(242,11,219):raise ValueError('Unexpected calculation shape')
    for key,total in [('raw_values','raw_total'),('facility_values','facility_total'),('j_values','disclosure_total')]:
        for value in data[key]:close(value,value,key)
        close(sum(data[key]),data[total],total)
    close(data['raw_total']+data['facility_total'],data['disclosure_total'],'Source totals')
    previous=sys.argv[:]
    try:
        sys.argv=['verify_electricity_summary.py',reference,calculation,output]
        runpy.run_path(str(ROOT/'공시자료 정리 코드'/'verify_electricity_summary.py'),run_name='__main__')
    finally:sys.argv=previous
    return {'output':output,'verified':True}


def write_review(work):
    work=Path(work);report=json.loads((work/'review.json').read_text(encoding='utf-8'));book=Workbook();book.remove(book.active);caches={}
    reviews=[(report['gas'],'가스검토','GasReview'),(report['electricity'],'전기검토','ElectricityReview')] if report.get('combined') else [(report,'사용량검토','EnergyReview')]
    for source,name,table_name in reviews:
        sheet=book.create_sheet(name);rows=source['rows'];cache={};caches[name]=cache
        sheet.append(['캠퍼스','동번호','건물명',f'{source["month"]-1}월 사용량',f'{source["month"]}월 사용량','전월 증감률',f'{source["year"]-1}년 {source["month"]}월','전년 동기 증감률','확인 상태','통합시트 행'])
        for r,item in enumerate(rows,2):
            sheet.append([item['campus'],item['code'].replace('_','-'),item['name'],item['previous'],item['current'],None,item['previousYear'],None,item['status'],item['row']])
            for col,base,key in [('F','D','monthlyRate'),('H','G','yearlyRate')]:
                expression='="n.a."' if item['rateUnavailable'] else f'=IF(OR({base}{r}="",{base}{r}=0,E{r}=""),"n.a.",(E{r}-{base}{r})/{base}{r})'
                # The saved formula still refers to its own row. Evaluate the
                # same expression at fixed addresses so its compiled form is reused.
                check='="n.a."' if item['rateUnavailable'] else '=IF(OR(A1="",A1=0,B1=""),"n.a.",(B1-A1)/A1)'
                values={'A1':item['previous'] if base=='D' else item['previousYear'],'B1':item['current']}
                actual=excel_value(check,{k:('' if v is None else v) for k,v in values.items()});expected=item[key]
                if expected is None:
                    if actual!='n.a.':raise ValueError('Review rate should be unavailable')
                else:close(actual,expected,f'{name}!{col}{r}')
                sheet[f'{col}{r}']=expression;cache[f'{col}{r}']=actual
        last=len(rows)+1
        body_font=Font(name='Arial',size=10);body_alignment=Alignment(vertical='center')
        for row in sheet:
            for cell in row:cell.font=body_font;cell.alignment=body_alignment
        for cell in sheet[1]:cell.font=Font(name='Arial',size=10,bold=True);cell.fill=PatternFill('solid',fgColor='F2F2F2');cell.alignment=Alignment(horizontal='center',vertical='center',wrap_text=True)
        for col,width in {'A':10,'B':14,'C':37,'D':19,'E':19,'F':17,'G':23,'H':20,'I':28,'J':14}.items():sheet.column_dimensions[col].width=width
        sheet.row_dimensions[1].height=32
        for r in range(2,last+1):
            sheet.row_dimensions[r].height=22
            for col in ['D','E','G']:sheet[f'{col}{r}'].number_format='#,##0.000;-#,##0.000;"-"'
            for col in ['F','H']:sheet[f'{col}{r}'].number_format='+0.0%;-0.0%;"-"'
        table=Table(displayName=table_name,ref=f'A1:J{last}');table.tableStyleInfo=TableStyleInfo(name='TableStyleLight1',showRowStripes=True);sheet.add_table(table);sheet.freeze_panes='A2'
    output=work/'검토목록.xlsx';book.save(output)
    # Save verified cached formula values as well as formulas for Excel viewers.
    with ZipFile(output) as z:
        parts={}
        for index,(_,name,_) in enumerate(reviews,1):
            part=f'xl/worksheets/sheet{index}.xml';xml=z.read(part).decode('utf-8')
            found=set();cache=caches[name]
            def replace(match):
                address=match[1]
                if address not in cache:return match.group()
                if address in found:raise ValueError('Duplicate review formula cell: '+address)
                found.add(address);value=cache[address];raw=re.sub(r'\s+t="[^"]*"','',match.group())
                if isinstance(value,str):raw=raw.replace('>',' t="str">',1);encoded=escape(value)
                else:encoded=format(float(value),'.16g')
                return re.sub(r'<v\s*/>|<v>.*?</v>',f'<v>{encoded}</v>',raw)
            xml=re.sub(r'<c\b[^>]*\br="([A-Z]+\d+)"[^>]*>.*?</c>',replace,xml,flags=re.S)
            if found!=cache.keys():raise ValueError('Missing review formula cells: '+', '.join(cache.keys()-found))
            ET.fromstring(xml);parts[part]=xml.encode('utf-8')
        temporary=output.with_suffix('.tmp')
        with ZipFile(temporary,'w') as saved:
            for info in z.infolist():saved.writestr(copy.copy(info),parts.get(info.filename,z.read(info.filename)))
    temporary.replace(output)
    saved=load_workbook(output,read_only=True,data_only=True)
    for name,cache in caches.items():
        values={cell.coordinate:cell.value for row in saved[name].iter_rows() for cell in row if hasattr(cell,'coordinate')}
        for address,value in cache.items():
            actual=values[address]
            if isinstance(value,str):
                if actual!=value:raise ValueError('Saved review text differs')
            else:close(actual,value,'Saved review rate')
    saved.close();return {'output':str(output),'sheets':len(reviews),'verified':True}


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('action',choices=['gas','gas-after','electricity','review']);parser.add_argument('paths',nargs='+');args=parser.parse_args()
    if args.action in {'gas','gas-after'}:result=verify_gas(args.paths[0],args.action=='gas-after')
    elif args.action=='electricity':result=write_electricity(*args.paths)
    else:result=write_review(args.paths[0])
    print(json.dumps(result,ensure_ascii=True))
