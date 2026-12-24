import json
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile
from openpyxl import Workbook,load_workbook
from server_spreadsheets import compiled_formula,excel_value,verify_gas,write_review,write_electricity


class ServerSpreadsheetTests(unittest.TestCase):
    def setUp(self):self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name)
    def tearDown(self):self.tmp.cleanup()
    def test_formula_engine_checks_distribution_and_rejects_bad_result(self):
        plan={'source_total':'9','fingerprint':'test-fingerprint','build':[{'row':3,'area':2,'input_col':'D','input':9,'formula':'=D3*C3/SUM(C3:C4)','expected':3,'code':'3'},{'row':4,'area':4,'input_col':'D','input':0,'formula':'=D3*C4/SUM(C3:C4)','expected':6,'code':'4'}]}
        (self.root/'plan.json').write_text(json.dumps(plan));result=verify_gas(self.root);self.assertEqual(result['validated'],2);self.assertEqual(result['fingerprint'],'test-fingerprint')
        plan['build'][1]['expected']=7;(self.root/'plan.json').write_text(json.dumps(plan))
        with self.assertRaises(ValueError):verify_gas(self.root)
    def test_formula_ranges_are_bounded(self):
        with self.assertRaises(ValueError):excel_value('=SUM(A1:A1000000)',{})
    def test_compiled_formula_reuses_parsing_but_recalculates_values(self):
        compiled_formula.cache_clear()
        expression='=IF(OR(A1="",A1=0,B1=""),"n.a.",(B1-A1)/A1)'
        for values,expected in [({'A1':10,'B1':20},1),({'A1':20,'B1':10},-.5),({'A1':0,'B1':10},'n.a.'),({'A1':'','B1':10},'n.a.'),({'A1':10,'B1':''},'n.a.')]:
            self.assertEqual(excel_value(expression,values),expected)
        self.assertEqual(compiled_formula.cache_info().misses,1)
        self.assertEqual(compiled_formula.cache_info().hits,4)
    def test_review_keeps_formulas_and_cached_values_for_zero_missing_and_pending(self):
        rows=[]
        for i,(before,now,year,monthly,yearly,pending) in enumerate([(10,20,5,1,3,False),(0,1,None,None,None,False),(10,None,10,None,None,False),(10,20,5,None,None,True)]):
            rows.append({'campus':'관악','code':str(i+1),'name':'Test','previous':before,'current':now,'previousYear':year,'monthlyRate':monthly,'yearlyRate':yearly,'rateUnavailable':pending,'status':'확인','row':i+3})
        report={'year':2026,'month':11,'rows':rows};(self.root/'review.json').write_text(json.dumps(report));write_review(self.root)
        values=load_workbook(self.root/'검토목록.xlsx',data_only=True);sheet=values.active;self.assertEqual(sheet['F2'].value,1);self.assertEqual(sheet['H2'].value,3)
        for address in ['F3','H3','F4','H4','F5','H5']:self.assertEqual(sheet[address].value,'n.a.')
        values.close();book=load_workbook(self.root/'검토목록.xlsx',data_only=False);self.assertTrue(book.active['F2'].value.startswith('=IF'));book.close()
    def test_electricity_author_preserves_other_sheets_and_original_package(self):
        book=Workbook();sheet=book.active;sheet.title='Sheet1'
        for row in range(1,246):
            for col in range(1,11):sheet.cell(row,col,0)
        sheet2=book.create_sheet('Sheet2');sheet2.append(['campus','code','date','usage','extra']);sheet2.append(['old','old','old',0,'old'])
        book.create_sheet('Keep')['A1']='unchanged';reference=self.root/'reference.xlsx';book.save(reference)
        data={'year':2026,'month':11,'raw_values':[1]*219+[0]*23,'facility_values':[0]*11,'j_values':[1]*219,'raw_total':219,'facility_total':0,'disclosure_total':219,'source_records':1,'source_rows':[['campus','111','2026_11',219,'']]};calculation=self.root/'calc.json';calculation.write_text(json.dumps(data));output=self.root/'summary.xlsx';write_electricity(str(reference),str(calculation),str(output))
        with ZipFile(reference) as before,ZipFile(output) as after:
            changed={name for name in before.namelist() if before.read(name)!=after.read(name)};self.assertEqual(changed,{'xl/worksheets/sheet1.xml','xl/worksheets/sheet2.xml'});self.assertEqual(after.testzip(),None)


if __name__=='__main__':unittest.main()
