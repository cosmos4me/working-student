"""Period guards only: temporary metadata, no edits to user spreadsheets."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile
import bridge
from disclosure_layout import resolve_period,project_period,column_label,extend_workbook_year


class PeriodTest(unittest.TestCase):
    def config(self, year=2027, mode='electricity'):
        return {'year':year,'month':11,'mode':mode,'outputMaster':'unused.xlsx','inputs':{}}

    def sheet(self, year):
        return {'values':{'CZ1':f'{year}년','CZ2':'동 No.','DA2':'건물명','DK2':'10월','DL2':'11월'}}

    def test_selected_year_matches_current_input_block(self):
        with patch.object(bridge,'read_sheet',return_value=self.sheet(2027)) as read:
            bridge.validate_period(self.config())
            read.assert_called_once_with('unused.xlsx',index=3)

    def test_other_year_cannot_be_written_to_2026_template(self):
        with patch.object(bridge,'read_sheet',return_value=self.sheet(2026)):
            with self.assertRaisesRegex(ValueError,'2027'):
                bridge.validate_period(self.config())

    def test_year_and_month_headers_are_exact(self):
        wrong_month=self.sheet(2027);wrong_month['values']['DL2']='10월'
        for sheet in [self.sheet(12027),wrong_month]:
            with patch.object(bridge,'read_sheet',return_value=sheet):
                with self.assertRaises(ValueError):bridge.validate_period(self.config())

    def test_gas_requires_matching_sfims_year(self):
        with tempfile.TemporaryDirectory() as directory:
            file=Path(directory)/'sfims.xlsx'
            c=self.config(mode='gas');c['inputs']['sfims']=str(file)
            for year in [2026,2027]:
                with ZipFile(file,'w') as z:
                    z.writestr('xl/workbook.xml',f'<workbook xmlns="{bridge.NS["m"]}"><sheets><sheet name="{year}년"/></sheets></workbook>')
                with patch.object(bridge,'read_sheet',return_value=self.sheet(2027)):
                    if year==2027:bridge.validate_period(c)
                    else:
                        with self.assertRaisesRegex(ValueError,'SFIMS'):bridge.validate_period(c)

    def test_multiple_year_blocks_use_each_years_identity_columns(self):
        v={**self.sheet(2026)['values'],'CK1':'2025년 1월 ~ 12월','CJ2':'동 No.','CK2':'건물명','CU2':'10월','CV2':'11월',
           'EA1':'2027년','EA2':'동번호','EB2':'건물명','EL2':'10월','EO2':'11월'}
        annual=resolve_period(v,2025,11)
        self.assertEqual((annual['targetColumn'],annual['buildingColumn']),('CV','CJ'))
        new=resolve_period(v,2027,11)
        self.assertEqual((new['targetColumn'],new['previousColumn']),('EO','EL'))
        self.assertEqual((new['buildingColumn'],new['nameColumn']),('EA','EB'))
        self.assertEqual((new['previousYearColumn'],new['previousYearBuildingColumn']),('DL','CZ'))

    def test_missing_year_and_previous_month_never_fall_back(self):
        v=self.sheet(2026)['values']
        with self.assertRaisesRegex(ValueError,'2027'):resolve_period(v,2027,11)
        del v['DK2']
        with self.assertRaisesRegex(ValueError,'전월'):resolve_period(v,2026,11)

    def test_duplicate_year_or_month_is_rejected(self):
        for extra in [{'EA1':'2026년'},{'DM2':'11월'}]:
            with self.assertRaisesRegex(ValueError,'중복'):resolve_period({**self.sheet(2026)['values'],**extra},2026,11)

    def test_missing_prior_year_is_not_an_invented_comparison(self):
        self.assertIsNone(resolve_period(self.sheet(2027)['values'],2027,11)['previousYearColumn'])

    def test_same_year_repeated_inside_one_title_is_unambiguous(self):
        v=self.sheet(2027)['values'];v['CZ1']='2027년 1월 ~ 2027년 12월'
        self.assertEqual(resolve_period(v,2027,11)['targetColumn'],'DL')

    def complete_headers(self):
        v={}
        for year,start in [(2025,88),(2026,104)]:
            v[f'{column_label(start)}1']=f'{year}년 1월 ~ 12월'
            labels=['동 No.','건물명']+[f'{m}월' for m in range(1,13)]+['합계','원단위(t/㎡)']
            v.update({f'{column_label(start+i)}2':text for i,text in enumerate(labels)})
        return v

    def test_verified_16_column_progression_predicts_future_year(self):
        v=self.complete_headers();p=project_period(v,2027,4)
        self.assertEqual((p['targetColumn'],p['previousColumn'],p['previousYearColumn']),('DU','DT','DE'))
        self.assertEqual((p['extension']['newStart'],p['extension']['newEnd']),('DP','EE'))
        self.assertEqual(project_period(v,2028,4)['targetColumn'],'EK')
        self.assertFalse(project_period(v,2026,4)['projected'])

    def test_unconfirmed_spacing_does_not_predict_positions(self):
        v=self.complete_headers();del v['CJ1']
        with self.assertRaises(ValueError):project_period(v,2027,4)
        v=self.complete_headers();v['DO2']='비고'
        with self.assertRaises(ValueError):project_period(v,2027,4)
        with self.assertRaises(ValueError):project_period(self.complete_headers(),2024,4)

    def test_future_existing_data_is_not_overwritten(self):
        v=self.complete_headers();v['DU3']=123
        with patch('gas_sfims_pipeline.read_sheet',return_value={'values':v,'formulas':{}}):
            with self.assertRaisesRegex(ValueError,'기존 데이터'):extend_workbook_year('unused.xlsx',3,2027,4)


if __name__=='__main__':unittest.main()
