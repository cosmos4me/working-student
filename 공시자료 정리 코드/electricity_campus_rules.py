"""Plan the lower campus rows; no workbook is written by this module."""
from decimal import Decimal
import sys
import re

NS={'m':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
CAMPUS_ROWS={228:('본관',1),229:('삼성암연구소',3),230:('분관',5),232:('치대',9)}

def plan_campus_rows(tree,value,boundary_path,month,target_column,previous_column,xls_deps=None,year=2026,name_column='DA'):
    if xls_deps:sys.path.insert(0,xls_deps)
    from tabular_inputs import open_boundary
    book=open_boundary(boundary_path,year)
    try:
        names=[n for n in book.sheet_names() if re.match(rf'^{year}(?!\d)',n)]
        if len(names)!=1:raise ValueError(f'시설지원과 자료에서 {year}년 시트를 확인할 수 없습니다.')
        sheet=book.sheet_by_name(names[0])
        source_row=28+month-1
        if sheet.cell_value(source_row,0)!=month:raise ValueError('연건캠퍼스 원본 월이 다릅니다.')
        def cell(address):return tree.find(f'.//m:c[@r="{address}"]',NS)
        changes={};styles={};report=[]
        for row,(name,col) in CAMPUS_ROWS.items():
            if value(cell(f'{name_column}{row}'))!=name:raise ValueError(f'{row}행 건물명 불일치: {name}')
            address=f'{target_column}{row}'
            if cell(address) is None:raise ValueError(f'대상 셀 없음: {address}')
            source_value=sheet.cell_value(source_row,col)
            if not isinstance(source_value,(int,float)):raise ValueError(f'{name} 원본 사용량이 비었습니다.')
            previous=value(cell(f'{previous_column}{row}'))
            if month>1 and (previous is None or Decimal(previous)!=Decimal(str(sheet.cell_value(source_row-1,col)))):
                raise ValueError(f'{name}: 통합시트 전월 값과 시설지원과 전월 값이 다릅니다.')
            changes[address]=Decimal(str(source_value))
            styles[address]=cell(f'{previous_column}{row}').attrib.get('s','0')
            report.append({'row':row,'name':name,'value':source_value,'source_row':source_row+1,'source_column':col+1})
        total=sum(changes.values())
        if total!=Decimal(str(sheet.cell_value(source_row,17))):raise ValueError('연건캠퍼스 합계가 원본과 다릅니다.')
        changes[f'{target_column}233']=total
        # The source note says Hamchun Hall is included in the main building.
        note=sheet.cell_value(28,7)
        if not isinstance(note,str) or '합쳐짐' not in note:raise ValueError('함춘회관 합산 기준이 변경됐습니다. 원본 확인이 필요합니다.')
        if value(cell(f'{name_column}231'))!='함춘회관':raise ValueError('231행 건물명이 변경됐습니다.')
        changes[f'{target_column}231']=None
        styles[f'{target_column}231']=cell(f'{previous_column}231').attrib.get('s','0')
        return changes,styles,{'rows':report,'total':str(total),'hamchun':'본관 합산, 별도 값 없음'}
    finally:
        book.release_resources()
