"""Read only: calculate and independently reconcile the monthly electricity inputs."""
import argparse
import csv
import json
import math
import re
import sys
from collections import defaultdict
from pathlib import Path
from openpyxl import load_workbook
from tabular_inputs import ams_records, open_boundary

parser=argparse.ArgumentParser()
parser.add_argument('--csv-input',required=True)
parser.add_argument('--reference-input',required=True)
parser.add_argument('--boundary-input',required=True)
parser.add_argument('--month',type=int,required=True)
parser.add_argument('--year',type=int,default=2026)
parser.add_argument('--json-output',required=True)
parser.add_argument('--xls-deps')
args=parser.parse_args()
if args.xls_deps:sys.path.insert(0,args.xls_deps)
def norm(value):return str(value or '').strip().replace('-','_')
def numeric(value):return float(value or 0)
book=load_workbook(args.reference_input,read_only=True,data_only=True)
sheet=book['Sheet1']
grid=list(sheet.iter_rows(min_row=1,max_row=245,max_col=10,values_only=True))
def old(row,column):return grid[row-1][column-1]
raw_rows={}
for row in range(3,245):
    match=re.search(r'관악\s*(.+?)(?:동|\[)',str(old(row,2) or ''))
    if match:raw_rows[norm(match[1])]=row
manual={'104_4':190,'223':131,'303':141,'43_2':223,'56_1':244,'59_1':229,'60_1':230,'941_1':241}
for code,row in manual.items():
    conflicts=[c for c,r in raw_rows.items() if r==row and c!=code]
    if conflicts:raise ValueError(f'Manual mapping conflicts at C{row}: {conflicts} versus {code}')
    raw_rows[code]=row
codes=[norm(old(row,7)) for row in range(3,222)]
areas=[numeric(old(row,9)) for row in range(3,222)]
groups=[('21',['21','21_1']),('30',['30','30_1']),('52',['52','52_1']),('68',['68','68_1','68_2']),('98',['98','98_2']),('104',['104','104_2','104_3']),('105',['105','105_1']),('313',['312','313'])]
btl_rows=list(range(191,202))+list(range(203,211))
btl_codes={codes[r-3] for r in btl_rows}
def calculate(raw_values,facility):
    special={'125':facility[0]+facility[1],'940':facility[3],'942':facility[4],'943':facility[5],'945':facility[6],'950':facility[7]+facility[8],'2파워 ESS':facility[9],'3파워 ESS':facility[10]}
    output=[];rules=[]
    for index,code in enumerate(codes):
        if code in special:value=special[code];rule='시설지원과'
        elif code in btl_codes:
            value=facility[2]*areas[index]/sum(areas[r-3] for r in btl_rows);rule='BTL 면적분배'
        else:
            group=next(((source,targets) for source,targets in groups if code in targets),None)
            if group:
                source,targets=group
                denom=sum(areas[i] for i,c in enumerate(codes) if c in targets)
                value=raw_values[raw_rows[source]-3]*areas[index]/denom;rule=f'{source}동 면적분배'
            elif code in raw_rows:
                value=raw_values[raw_rows[code]-3];rule=f'C{raw_rows[code]} 직접연결'
            else:value=0;rule='원본 연결 없음(기준 양식 0)'
        if not math.isfinite(value):raise ValueError(f'Invalid J value: {code}')
        output.append(value);rules.append(rule)
    return output,rules

old_raw=[numeric(old(row,3)) for row in range(3,245)]
old_facility=[numeric(old(row,6)) for row in range(3,14)]
baseline,_=calculate(old_raw,old_facility)
baseline_errors=[{'row':i+3,'code':codes[i],'expected':v,'old':old(i+3,10)} for i,v in enumerate(baseline) if abs(v-numeric(old(i+3,10)))>1e-6]
if baseline_errors:raise ValueError('Prior-template rules do not match: '+json.dumps(baseline_errors,ensure_ascii=False))

source_rows=ams_records(args.csv_input,args.year,args.month)
by_code=defaultdict(float)
for r in source_rows:by_code[norm(r[1])]+=float(r[3] or 0)
excluded={'943':'시설지원과 자료로 대체','68_1':'기준 양식은 68동 면적분배 사용','문서고.csv':'기준 양식의 공시 대상 동번호 없음','저류조.csv':'기준 양식의 공시 대상 동번호 없음'}
unmatched={c:v for c,v in by_code.items() if c not in raw_rows and c not in excluded and v!=0}
if unmatched:raise ValueError('Unmatched source codes: '+json.dumps(unmatched,ensure_ascii=False))
raw_values=[0.0 for _ in range(242)]
for code,row in raw_rows.items():
    if code not in excluded:raw_values[row-3]=by_code.get(code,0.0)

xls=open_boundary(args.boundary_input,args.year)
year_sheets=[n for n in xls.sheet_names() if re.match(rf'^{args.year}(?!\d)',n)]
if len(year_sheets)!=1:raise ValueError(f'시설지원과 자료에서 {args.year}년 시트를 확인할 수 없습니다.')
year_sheet=year_sheets[0]
xs=xls.sheet_by_name(year_sheet)
offset=args.month-1
spec=[('hoam1',48+offset,5),('hoam2',48+offset,7),('btl',48+offset,9),('940',8+offset,13),('942',8+offset,15),('943',8+offset,17),('945',68+offset,3),('950_day',48+offset,1),('950_night',48+offset,3),('2power',8+offset,9),('3power',8+offset,11)]
facility=[];facility_sources=[]
for key,row,col in spec:
    if int(xs.cell_value(row,0))!=args.month:raise ValueError(f'Boundary month mismatch: row {row+1}')
    v=xs.cell_value(row,col)
    if not isinstance(v,(int,float)):raise ValueError(f'Missing boundary numeric value: {key}')
    facility.append(float(v));facility_sources.append({'key':key,'sheet':year_sheet,'row':row+1,'column':col+1,'value':v})
xls.release_resources()
output,rules=calculate(raw_values,facility)
raw_total=sum(raw_values);facility_total=sum(facility);disclosure_total=sum(output)
if abs(raw_total+facility_total-disclosure_total)>1e-6:raise ValueError(f'Reconciliation mismatch: {raw_total}+{facility_total}!={disclosure_total}')
source_total=sum(by_code.values());excluded_total=sum(by_code.get(c,0) for c in excluded)
if abs(source_total-excluded_total-raw_total)>1e-6:raise ValueError('Source/raw totals do not reconcile')
details=[{'row':i+3,'code':c,'value':output[i],'rule':rules[i]} for i,c in enumerate(codes)]
payload={'year':args.year,'month':args.month,'raw_values':raw_values,'facility_values':facility,'j_values':output,'raw_total':raw_total,'facility_total':facility_total,'disclosure_total':disclosure_total,'source_total':source_total,'source_records':len(source_rows),'source_rows':[[r[0],r[1],r[2],float(r[3] or 0),r[4] if len(r)>4 else ''] for r in source_rows],'excluded':{c:{'value':by_code.get(c,0),'reason':why} for c,why in excluded.items()},'facility_sources':facility_sources,'baseline_mismatches':len(baseline_errors),'details':details}
Path(args.json_output).write_text(json.dumps(payload,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps({k:payload[k] for k in ['month','source_records','source_total','raw_total','facility_total','disclosure_total','excluded','baseline_mismatches']},ensure_ascii=False))
