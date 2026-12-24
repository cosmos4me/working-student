"""Create data-only alternative-format QA inputs in an explicit test folder."""
import argparse
import csv
import json
import sys
from pathlib import Path
ROOT=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(ROOT/'공시자료 정리 코드'))
from tabular_inputs import data_rows,open_boundary
from openpyxl import Workbook

def generate(gas,ams,boundary,out):
    out=Path(out);out.mkdir(parents=True,exist_ok=True)
    gas_out=out/'gas.csv'
    with gas_out.open('w',encoding='utf-8-sig',newline='') as f:csv.writer(f).writerows(data_rows(gas))
    book=Workbook(write_only=True);sheet=book.create_sheet('전체')
    for row in data_rows(ams):sheet.append(row)
    ams_out=out/'ams.xlsx';book.save(ams_out);book.close()
    source=open_boundary(boundary,2026)
    try:
        names=[n for n in source.sheet_names() if n.startswith('2026')];assert len(names)==1
        raw=source.sheet_by_name(names[0]);book=Workbook(write_only=True);sheet=book.create_sheet(names[0])
        for r in range(raw.nrows):sheet.append([raw.cell_value(r,c) for c in range(raw.ncols)])
        boundary_out=out/'boundary.xlsx';book.save(boundary_out);book.close()
        boundary_csv=out/'boundary.csv'
        with boundary_csv.open('w',encoding='utf-8-sig',newline='') as f:csv.writer(f).writerows([[raw.cell_value(r,c) for c in range(raw.ncols)] for r in range(raw.nrows)])
    finally:source.release_resources()
    return {'gas':str(gas_out),'ams':str(ams_out),'boundary':str(boundary_out),'boundaryCsv':str(boundary_csv)}

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--gas',required=True);p.add_argument('--ams',required=True);p.add_argument('--boundary',required=True);p.add_argument('--out',required=True);a=p.parse_args()
    print(json.dumps(generate(a.gas,a.ams,a.boundary,a.out),ensure_ascii=True))
