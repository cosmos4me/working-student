import csv
import io
import sys
import tempfile
import unittest
from pathlib import Path
from decimal import Decimal
from zipfile import ZipFile

ROOT=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(ROOT/'공시자료 정리 코드'))
from tabular_inputs import ams_records, data_rows, gas_source, open_boundary, file_format
from openpyxl import Workbook


class Formats(unittest.TestCase):
    def setUp(self):self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)
    def tearDown(self):self.temp.cleanup()
    def text(self,name,rows,encoding='utf-8-sig',delimiter=','):
        path=self.root/name
        with path.open('w',encoding=encoding,newline='') as f:csv.writer(f,delimiter=delimiter).writerows(rows)
        return path
    def excel(self,name,rows,title='Sheet1'):
        path=self.root/name;book=Workbook();sheet=book.active;sheet.title=title
        for row in rows:sheet.append(row)
        book.save(path);book.close();return path
    def ams(self):return [['캠퍼스코드','동코드(셀서식을 일반으로 변경)','날짜','값'],['11','43-2',"'2026_11월",'1,234.5','관악'],['11','2',"'2026_10월",8]]
    def gas(self):
        row1=['캠퍼스','계열','동번호','건물명','납부구분','계약번호'];row2=['']*6
        for month in range(1,13):row1.extend([month,'']);row2.extend(['사용량','사용금액'])
        row=['관악','','43-2','','','']+sum(([100+month,999999] for month in range(1,13)),[])
        return [row1,row2,row]
    def test_text_encodings_and_delimiters(self):
        for encoding,delimiter in [('cp949',','),('utf-8',','),('utf-8-sig',';'),('utf-16','\t')]:
            with self.subTest(encoding=encoding,delimiter=delimiter):
                p=self.text('input.csv',self.ams(),encoding,delimiter);r=ams_records(p,2026,11);self.assertEqual(len(r),1);self.assertEqual(r[0][1],'43-2');self.assertEqual(r[0][3],1234.5)
    def test_excel_ams_matches_csv(self):
        a=ams_records(self.text('a.csv',self.ams()),2026,11);b=ams_records(self.excel('b.xlsx',self.ams()),2026,11);self.assertEqual(a,b)
    def test_real_format_wins_over_suffix(self):
        p=self.text('misnamed.xlsx',self.ams());self.assertEqual(file_format(p),'text');self.assertEqual(ams_records(p,2026,11)[0][3],1234.5)
        p=self.excel('misnamed.csv',self.ams());self.assertEqual(file_format(p),'xlsx');self.assertEqual(ams_records(p,2026,11)[0][3],1234.5)
    def test_reordered_columns_and_dates(self):
        p=self.text('a.csv',[['사용량(kWh)','사용월','건물번호'],['3.25','2026-11','007'],['8','2026-10','007']]);r=ams_records(p,2026,11);self.assertEqual(r[0][1],'007');self.assertEqual(r[0][3],3.25)
    def test_missing_or_duplicate_headers_stop(self):
        for rows in [[['건물번호','값'],['1','2']],[['동번호','동코드','날짜','값'],['1','2','2026_11월','3']]]:
            with self.assertRaises(ValueError):ams_records(self.text('a.csv',rows),2026,11)
    def test_blank_invalid_and_nonfinite_usage_stop(self):
        for usage in ['', 'abc','NaN','inf','1,23']:
            rows=self.ams();rows[1][3]=usage
            with self.subTest(usage=usage),self.assertRaises(ValueError):ams_records(self.text('a.csv',rows),2026,11)
    def test_wrong_month_stops(self):
        with self.assertRaisesRegex(ValueError,'No source records'):ams_records(self.text('a.csv',self.ams()),2027,11)
    def test_gas_csv_and_excel_preserve_usage_not_cost(self):
        a=gas_source(self.text('a.csv',self.gas()),11);b=gas_source(self.excel('b.xlsx',self.gas()),11);self.assertEqual(a,b);self.assertEqual(a['values']['AA3'],Decimal(111));self.assertEqual(a['values']['Y3'],Decimal(110))
    def test_gas_month_and_usage_headers_are_required(self):
        rows=self.gas();rows[1][26]='사용금액'
        with self.assertRaisesRegex(ValueError,'사용량 열'):gas_source(self.text('a.csv',rows),11)
    def test_gas_missing_value_is_not_silently_zero(self):
        rows=self.gas();rows[2][26]=''
        with self.assertRaisesRegex(ValueError,'비었습니다'):gas_source(self.text('a.csv',rows),11)
    def test_underreported_excel_dimensions(self):
        p=self.excel('bad.xlsx',self.ams());q=self.root/'updated.xlsx'
        import re
        with ZipFile(p) as src,ZipFile(q,'w') as out:
            for item in src.infolist():
                b=src.read(item.filename)
                if item.filename=='xl/worksheets/sheet1.xml':b=re.sub(rb'<dimension ref="[^"]*"',b'<dimension ref="A1:A1"',b)
                out.writestr(item,b)
        self.assertEqual(ams_records(q,2026,11)[0][3],1234.5)
    def test_boundary_csv_and_excel_are_equivalent(self):
        rows=[['2026년 조직경계'],['월','합계'],[11,1234.5],['','','','','','','','함춘회관은 본관에 합쳐짐']]
        files=[self.text('a.csv',rows),self.excel('b.xlsx',rows,'2026년')]
        results=[]
        for p in files:
            b=open_boundary(p,2026)
            try:s=b.sheet_by_name('2026년');results.append([s.cell_value(2,0),s.cell_value(2,1),s.cell_value(3,7)])
            finally:b.release_resources()
        self.assertEqual(results[0],results[1])
    def test_boundary_csv_requires_matching_year(self):
        with self.assertRaisesRegex(ValueError,'2026년 표시'):open_boundary(self.text('a.csv',[['2025년'],[11,12]]),2026)
    def test_binary_and_non_excel_zip_stop(self):
        p=self.root/'a.xls';p.write_bytes(b'\x00\x01\x02')
        with self.assertRaisesRegex(ValueError,'바이너리'):file_format(p)
        p=self.root/'a.xlsx'
        with ZipFile(p,'w') as z:z.writestr('test.txt','not a workbook')
        with self.assertRaisesRegex(ValueError,'ZIP'):file_format(p)


if __name__=='__main__':unittest.main()
