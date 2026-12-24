"""Read data-only inputs by their real format. Never rewrite a user's workbook."""
import csv
import io
import re
import sys
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from zipfile import ZipFile

MAX_CELLS = 2000000
XLS_MAGIC = bytes.fromhex('d0cf11e0a1b11ae1')


def file_format(path):
    with Path(path).open('rb') as stream: head = stream.read(8192)
    if head.startswith(XLS_MAGIC): return 'xls'
    if head.startswith(b'PK'):
        with ZipFile(path) as book:
            parts = book.infolist()
            if len(parts)>10000 or sum(p.file_size for p in parts)>250*1024*1024:
                raise ValueError('엑셀 압축 해제 크기 제한을 초과했습니다.')
            if 'xl/workbook.xml' not in book.namelist(): raise ValueError('엑셀 통합문서가 아닌 ZIP 파일입니다.')
        return 'xlsx'
    if head.startswith((b'\xff\xfe', b'\xfe\xff')): return 'text'
    if b'\x00' in head: raise ValueError('지원하지 않는 바이너리 파일입니다. XLS·XLSX·CSV·TSV를 선택하세요.')
    if head.lstrip().startswith((b'<html',b'<!DOCTYPE',b'<?xml')):
        raise ValueError('HTML/XML 문서입니다. 엑셀 XLSX 또는 CSV로 저장해 주세요.')
    return 'text'


def text_rows(path):
    data=Path(path).read_bytes()
    if len(data)>32*1024*1024: raise ValueError('입력 파일은 32MB 이하여야 합니다.')
    encodings=['utf-16'] if data.startswith((b'\xff\xfe',b'\xfe\xff')) else ['utf-8-sig','cp949']
    text=None
    for encoding in encodings:
        try:text=data.decode(encoding);break
        except UnicodeDecodeError:pass
    if text is None:raise ValueError('문자 인코딩을 읽을 수 없습니다. UTF-8 또는 CP949 CSV로 저장해 주세요.')
    try:delimiter=csv.Sniffer().sniff(text[:65536],delimiters=',;\t').delimiter
    except csv.Error:
        # Some AMS exports have four header fields and five body fields.
        lines=[line for line in text.splitlines() if line.strip()][:64]
        counts={d:sum(line.count(d) for line in lines) for d in [',',';','\t']};delimiter=max(counts,key=counts.get)
        if not counts[delimiter]:raise ValueError('구분된 표를 찾지 못했습니다. CSV/TSV의 헤더와 구분자를 확인하세요.')
    rows=[];cells=0
    for row in csv.reader(io.StringIO(text),delimiter=delimiter,strict=True):
        cells+=len(row)
        if cells>MAX_CELLS:raise ValueError('표 크기 제한을 초과했습니다.')
        rows.append(row)
    return rows


def xlrd_module():
    dependencies=Path(__file__).resolve().parent.parent/'pydeps'
    if str(dependencies) not in sys.path:sys.path.insert(0,str(dependencies))
    import xlrd
    return xlrd


def matrix_rows(sheet):
    # Exported files sometimes declare A1:A1 despite containing a complete table.
    # Read the actual row stream, and bound it independently of that declaration.
    sheet.reset_dimensions();rows=[];cells=0
    for row in sheet.iter_rows(values_only=True):
        cells+=len(row)
        if len(rows)>=100000 or cells>MAX_CELLS:raise ValueError('표 크기 제한을 초과했습니다.')
        rows.append(list(row))
    return rows


def data_rows(path, *, sheet_name=None):
    kind=file_format(path)
    if kind=='text':return text_rows(path)
    if kind=='xls':
        book=xlrd_module().open_workbook(str(path),on_demand=True)
        try:
            sheet=book.sheet_by_name(sheet_name) if sheet_name else book.sheet_by_index(0)
            if sheet.nrows*sheet.ncols>MAX_CELLS:raise ValueError('표 크기 제한을 초과했습니다.')
            xlrd=xlrd_module();rows=[]
            for i in range(sheet.nrows):
                values=sheet.row_values(i)
                for j,kind in enumerate(sheet.row_types(i)):
                    if kind==xlrd.XL_CELL_DATE:values[j]=xlrd.xldate_as_datetime(values[j],book.datemode)
                rows.append(values)
            return rows
        finally:book.release_resources()
    from openpyxl import load_workbook
    # A file object avoids trusting a possibly incorrect suffix.
    with Path(path).open('rb') as stream:
        book=load_workbook(stream,read_only=True,data_only=True,keep_links=False)
        try:
            sheet=book[sheet_name] if sheet_name else book.worksheets[0]
            return matrix_rows(sheet)
        finally:book.close()


def numeric(value, location, *, blank=None):
    if value is None or isinstance(value,str) and not value.strip():return blank
    if isinstance(value,bool):raise ValueError(f'{location}: 사용량에 참/거짓 값이 있습니다.')
    text=str(value).strip()
    if not re.fullmatch(r'[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[Ee][+-]?\d+)?',text):
        raise ValueError(f'{location}: 숫자 사용량을 확인하세요 ({text[:40]}).')
    try:result=Decimal(text.replace(',',''))
    except InvalidOperation:raise ValueError(f'{location}: 숫자 형식을 확인하세요.')
    if not result.is_finite():raise ValueError(f'{location}: 유한한 사용량이 아닙니다.')
    return result


def header(value):return re.sub(r'[^0-9a-z가-힣]','',str(value or '').strip().lower())


def usage_period(value):
    if isinstance(value,(date,datetime)):return value.year,value.month
    text=str(value or '').strip().lstrip("'")
    if re.fullmatch(r'\d{6}(?:\.0)?',text):return int(text[:4]),int(text[4:6])
    match=re.fullmatch(r'(\d{4})\s*(?:년|[_/.-])\s*(\d{1,2})(?:월)?(?:[-/.]\d{1,2}(?:[ T].*)?)?',text)
    if not match:return None
    year,month=map(int,match.groups());return (year,month) if 1<=month<=12 else None


def ams_records(path, year, month):
    rows=data_rows(path)
    aliases={
        'code':{'동코드','동번호','건물번호','건물코드','동no','buildingcode'},
        'period':{'날짜','사용월','사용년월','년월','연월','사용연월','date','month'},
        'usage':{'값','사용량','전력사용량','전기사용량','전력량','사용량kwh','전기사용량kwh','전력량kwh','usage','kwh'},
        'campus':{'캠퍼스코드','캠퍼스','campus'},'name':{'건물명','건물','명칭','buildingname'},
    }
    chosen=None
    for r,row in enumerate(rows[:10]):
        keys=[header(v) for v in row];mapping={}
        for field,names in aliases.items():
            indices=[i for i,key in enumerate(keys) if key in names or field=='code' and key.startswith('동코드셀서식')]
            if len(indices)>1:raise ValueError(f'전체 사용량 표에 {field} 열이 중복됩니다.')
            if indices:mapping[field]=indices[0]
        if {'code','period','usage'}<=mapping.keys():chosen=(r,mapping);break
    if chosen is None:raise ValueError('전체 사용량 표에 동코드·사용월(날짜)·사용량(값) 헤더가 필요합니다. 엑셀은 첫 번째 시트를 읽습니다.')
    start,mapping=chosen;result=[]
    for number,row in enumerate(rows[start+1:],start+2):
        def cell(key,default=''):
            i=mapping.get(key);return row[i] if i is not None and i<len(row) else default
        if usage_period(cell('period'))!=(year,month):continue
        code=str(cell('code')).strip()
        if isinstance(cell('code'),(int,float)) and float(cell('code')).is_integer():code=str(int(cell('code')))
        amount=numeric(cell('usage'),f'전체 사용량 {number}행',blank=None)
        if not code or amount is None:raise ValueError(f'전체 사용량 {number}행의 동번호 또는 사용량이 비어 있습니다.')
        name=cell('name')
        if not name and mapping['code']==1 and mapping['period']==2 and mapping['usage']==3 and len(row)>4:name=row[4]
        result.append([cell('campus'),code,f"'{year}_{month:02d}월",float(amount),name])
    if not result:raise ValueError('No source records for requested month')
    return result


def gas_source(path, source_month):
    rows=data_rows(path)
    if len(rows)<3 or len(rows[0])<3 or header(rows[0][2]) not in {'동번호','동코드','건물번호'}:
        raise ValueError('가스 원본은 C열 동번호와 월별 사용량 열이 있는 기존 표 전체가 필요합니다. 엑셀은 첫 번째 시트를 읽습니다.')
    values={}
    for month in [source_month-1,source_month]:
        index=6+2*(month-1)
        label=rows[0][index] if len(rows[0])>index else None
        label=str(int(label)) if isinstance(label,(int,float)) and float(label).is_integer() else header(label)
        if label not in {str(month),f'{month}월'}:
            raise ValueError(f'가스 원본에서 {month}월 헤더를 확인할 수 없습니다. 기존 표의 열 배치를 유지해 주세요.')
        if len(rows[1])<=index or header(rows[1][index]) not in {'사용량','가스사용량','도시가스사용량'}:
            raise ValueError(f'가스 {month}월 열이 사용량 열인지 확인하세요. 사용금액은 반영하지 않습니다.')
    def col(n):
        out=''
        while n:n,r=divmod(n-1,26);out=chr(65+r)+out
        return out
    for number,row in enumerate(rows[2:],3):
        code=row[2] if len(row)>2 else None
        if code is None:continue
        if isinstance(code,(int,float)) and float(code).is_integer():code=str(int(code))
        if not re.fullmatch(r'\d+(?:[-_]\d+)?',str(code).strip()):continue
        values[f'C{number}']=str(code).strip()
        for month in [source_month-1,source_month]:
            index=6+2*(month-1)
            value=row[index] if len(row)>index else None
            if value is None or isinstance(value,str) and not value.strip():
                raise ValueError(f'가스 {number}행 {month}월 사용량이 비었습니다. 실제 0이면 숫자 0을 넣어 주세요.')
            values[f'{col(index+1)}{number}']=numeric(value,f'가스 {number}행 {month}월')
    if not values:raise ValueError('가스 원본에 유효한 동번호·사용량이 없습니다.')
    return {'name':'원본','values':values}


class MatrixSheet:
    def __init__(self,rows):self.rows=rows;self.nrows=len(rows);self.ncols=max(map(len,rows),default=0)
    def cell_value(self,row,col):
        value=self.rows[row][col] if row<len(self.rows) and col<len(self.rows[row]) else ''
        if value is None:return ''
        if isinstance(value,str):
            try:number=numeric(value,'조직경계')
            except ValueError:return value
            return float(number) if number is not None else ''
        return value


class BoundaryBook:
    def __init__(self,path,year):
        self.path=path;self.year=year;self.kind=file_format(path);self.book=None;self.sheets={}
        if self.kind=='xls':self.book=xlrd_module().open_workbook(str(path),on_demand=True);self.names=self.book.sheet_names()
        elif self.kind=='xlsx':
            from openpyxl import load_workbook
            self.stream=Path(path).open('rb');self.book=load_workbook(self.stream,read_only=True,data_only=True,keep_links=False);self.names=self.book.sheetnames
        else:
            rows=text_rows(path)
            if not any(re.search(rf'(?<!\d){year}(?!\d)',str(cell)) for row in rows[:8] for cell in row):
                raise ValueError(f'조직경계 CSV/TSV는 {year}년 표시가 있는 해당 연도 시트 전체를 내보내 주세요.')
            self.names=[f'{year}년'];self.sheets[self.names[0]]=MatrixSheet(rows)
    def sheet_names(self):return self.names
    def sheet_by_name(self,name):
        if self.kind=='xls':return self.book.sheet_by_name(name)
        if name not in self.sheets:
            sheet=self.book[name]
            self.sheets[name]=MatrixSheet(matrix_rows(sheet))
        return self.sheets[name]
    def release_resources(self):
        if self.book:
            if self.kind=='xls':self.book.release_resources()
            else:self.book.close();self.stream.close()


def open_boundary(path,year):return BoundaryBook(path,year)
