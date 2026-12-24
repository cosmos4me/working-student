"""Compare web outputs to execution of the supplied notebook's original cells."""
import ast
import contextlib
import csv
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile
import pandas as pd
ROOT=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(ROOT/'데이터 정리 코드'))
from time_series_pipeline import run, NAME_MAP


def write_tsv(path,rows):
    with Path(path).open('w',encoding='cp949',newline='') as f:csv.writer(f,delimiter='\t').writerows(rows)


class NotebookReference(ast.NodeTransformer):
    def __init__(self,overrides):self.overrides=overrides
    def visit_ImportFrom(self,node):return None if node.module=='google.colab' else node
    def visit_Assign(self,node):
        if len(node.targets)==1 and isinstance(node.targets[0],ast.Name) and node.targets[0].id in self.overrides:
            node.value=ast.Constant(self.overrides[node.targets[0].id]);return node
        return self.generic_visit(node)
    def visit_Expr(self,node):
        if isinstance(node.value,ast.Call) and isinstance(node.value.func,ast.Attribute):
            f=node.value.func
            if isinstance(f.value,ast.Name) and (f.value.id=='files' or f.value.id=='shutil' and f.attr=='make_archive'):return None
        return self.generic_visit(node)
    def visit_Constant(self,node):
        # Pandas 3 removed the uppercase alias; the hourly interval is unchanged.
        if node.value=='1H':node.value='1h'
        return node


def reference(mode,folder,input_file=None):
    source=ROOT/'근로장학.ipynb'
    if not source.exists():source=Path(__file__).resolve().parent/'fixtures'/'notebook_reference.ipynb'
    notebook=json.loads(source.read_text(encoding='utf-8'))
    env={};original=Path.cwd();os.chdir(folder)
    try:
        indices=[1,2] if mode=='ebvs' else [4]
        with contextlib.redirect_stdout(io.StringIO()):
            for index in indices:
                source=''.join(notebook['cells'][index]['source']);source='\n'.join(line for line in source.splitlines() if not line.lstrip().startswith('!'))
                overrides={'data_prefix':'202611','DATE_PREFIX':'202611'}
                if input_file is not None:overrides['file_path']=str(input_file)
                tree=NotebookReference(overrides).visit(ast.parse(source));ast.fix_missing_locations(tree);exec(compile(tree,'notebook-reference','exec'),env)
    finally:os.chdir(original)
    return folder/('202611_최종결과물' if mode=='ebvs' else '202611_에너지_CSV_통합결과')


class SeriesTests(unittest.TestCase):
    def setUp(self):self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name)
    def tearDown(self):self.tmp.cleanup()
    def config(self,mode,inputs):
        work=self.root/(mode+'-job');work.mkdir();return {'mode':mode,'year':2026,'month':11,'work':str(work),'inputs':[{'name':Path(p).name,'path':str(p)} for p in inputs]}
    def ebvs_file(self):
        path=self.root/'AMS_ELECTRIC_20261101_20261130_test.xls';rows=[['AE_LOCATION','AE_DATE','AE_VALUE']]
        for code in NAME_MAP:
            rows.extend([[code,'2026-11-01 00:00:00',1],[code,'2026-11-01 00:30:00',2],[code,'2026-11-01 01:00:00',3],[code,'2026-11-02 01:00:00',4]])
        write_tsv(path,rows);return path
    def bems_files(self,folder=None):
        folder=folder or self.root;paths=[]
        for building in ['43','56','75']:
            for suffix,cols in [('에너지원별',['전기','태양광']),('용도별',['급탕','냉방','난방'])]:
                p=folder/f'202611_{building}_{suffix}.xls';rows=[['시간',*cols],['2026-11-01 0',*range(1,len(cols)+1)],['2026-11-01 1',*range(2,len(cols)+2)],['2026-11-01 1',*range(3,len(cols)+3)],['2026-11-02 24',*range(4,len(cols)+4)]];write_tsv(p,rows);paths.append(p)
        return paths
    def compare(self,report,reference_root):
        actual_root=Path(report['output']).parent/'csv';expected={p.relative_to(reference_root).as_posix() for p in reference_root.rglob('*.csv')};actual={f['path'] for f in report['files']};self.assertEqual(expected,actual)
        for name in expected:
            a=pd.read_csv(actual_root/name,encoding='utf-8-sig');b=pd.read_csv(reference_root/name,encoding='utf-8-sig');pd.testing.assert_frame_equal(a,b,check_dtype=False,rtol=1e-12,atol=1e-9)
        with ZipFile(report['output']) as z:self.assertEqual(set(z.namelist()),expected);self.assertIsNone(z.testzip())
    def test_ebvs_matches_notebook_for_all_twelve_devices(self):
        raw=self.ebvs_file();c=self.config('ebvs',[raw]);report=run(c);ref=self.root/'reference';ref.mkdir();self.compare(report,reference('ebvs',ref,raw));self.assertEqual(report['fileCount'],16);self.assertEqual(report['individualTotal'],120);self.assertEqual(report['regionTotal'],110)
    def test_bems_matches_notebook_six_files_fifteen_csv_and_24_hour(self):
        paths=self.bems_files();report=run(self.config('bems',paths));ref=self.root/'reference';ref.mkdir()
        for p in paths:shutil.copyfile(p,ref/p.name)
        self.compare(report,reference('bems',ref));self.assertEqual(report['fileCount'],15)
        self.assertIn('24시',pd.read_csv(Path(report['output']).parent/'csv/43동/전기/11월.csv').columns)
    def test_bems_missing_and_duplicate_files_stop(self):
        paths=self.bems_files()
        with self.assertRaisesRegex(ValueError,'6개'):run(self.config('bems',paths[:5]))
        shutil.rmtree(self.root/'bems-job')
        with self.assertRaisesRegex(ValueError,'중복'):run(self.config('bems',paths[:5]+paths[:1]))
    def test_bems_wrong_filename_and_missing_column_stop(self):
        paths=self.bems_files();bad=self.root/'wrong.xls';shutil.copyfile(paths[0],bad)
        with self.assertRaisesRegex(ValueError,'파일명'):run(self.config('bems',[bad]+paths[1:]))
        shutil.rmtree(self.root/'bems-job');write_tsv(paths[0],[['시간','전기'],['2026-11-01 0',1]])
        with self.assertRaisesRegex(ValueError,'필수 열'):run(self.config('bems',paths))
    def test_ebvs_invalid_numeric_and_date_stop_without_zip(self):
        p=self.root/'bad.xls';write_tsv(p,[['AE_LOCATION','AE_DATE','AE_VALUE'],[111,'2026-11-01 00:00','x']])
        with self.assertRaises(ValueError):run(self.config('ebvs',[p]))
        self.assertEqual(list(self.root.rglob('*.zip')),[])
    def test_ebvs_only_dormitory_has_individual_but_no_region(self):
        p=self.root/'dorm.csv';write_tsv(p,[['AE_LOCATION','AE_DATE','AE_VALUE'],[114,'2026-11-01 00:00',5]])
        report=run(self.config('ebvs',[p]));self.assertEqual(report['fileCount'],1);self.assertEqual(report['regionTotal'],0)
    def test_outside_prefix_month_is_reported_and_preserved(self):
        p=self.root/'outside.csv';write_tsv(p,[['AE_LOCATION','AE_DATE','AE_VALUE'],[111,'2026-12-01 00:00',5]])
        report=run(self.config('ebvs',[p]));self.assertEqual(report['individualTotal'],5);self.assertTrue(any('기준월 외' in w for w in report['warnings']))

    def test_custom_evs_settings_change_files_and_exclusion(self):
        p=self.root/'custom.csv';write_tsv(p,[['AE_LOCATION','AE_DATE','AE_VALUE'],[114,'2026-11-01 00:00',5]])
        config=self.config('ebvs',[p]);config['settings']={'nameMap':{'114':'Custom device'},'regionMap':{'1':'Custom region'},'excludedCodes':[]}
        report=run(config);self.assertEqual(report['regionTotal'],5);self.assertEqual({f['path'] for f in report['files']},{'202611_Custom device.csv','202611_Custom region.csv'});self.assertEqual(report['settings'],config['settings'])

    def test_custom_bems_buildings_and_output_paths(self):
        paths=self.bems_files();renamed=[]
        for p in paths:
            q=p.with_name(p.name.replace('_75_','_902_'));p.rename(q);renamed.append(q)
        config=self.config('bems',renamed);config['settings']={'buildings':['43','56','902']};report=run(config)
        self.assertEqual(report['fileCount'],15);self.assertTrue(any(f['path'].startswith('902동/') for f in report['files']));self.assertFalse(any(f['path'].startswith('75동/') for f in report['files']))

    def test_extra_bems_building_preserves_original_outputs_and_totals(self):
        paths=self.bems_files();before=run(self.config('bems',paths));extended=list(paths)
        for source in paths[-2:]:
            target=source.with_name(source.name.replace('_75_','_902_'));shutil.copyfile(source,target);extended.append(target)
        config={'mode':'bems','year':2026,'month':11,'work':str(self.root/'extended'),'inputs':[{'name':p.name,'path':str(p)} for p in extended],'settings':{'buildings':['43','56','75','902']}}
        Path(config['work']).mkdir();after=run(config)
        self.assertEqual(after['buildingCount'],4);self.assertEqual(after['fileCount'],20)
        self.assertEqual(after['totals'][:15],before['totals'])
        with ZipFile(before['output']) as old,ZipFile(after['output']) as new:
            for name in old.namelist():self.assertEqual(new.read(name),old.read(name))
            for name in old.namelist():
                if name.startswith('75동/'):self.assertEqual(new.read(name.replace('75동/','902동/',1)),old.read(name))

    def test_invalid_settings_reject_before_output(self):
        raw=self.ebvs_file();config=self.config('ebvs',[raw]);config['settings']={'nameMap':{'111':'../bad'}}
        with self.assertRaisesRegex(ValueError,'이름'):run(config)
        self.assertFalse((Path(config['work'])/'csv').exists())
        config['settings']={'nameMap':{'111':'same'},'regionMap':{'1':'same'}}
        with self.assertRaisesRegex(ValueError,'중복'):run(config)


if __name__=='__main__':unittest.main()
