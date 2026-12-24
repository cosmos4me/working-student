"""Run the existing pipelines in browser memory; no network or subprocesses."""
import argparse
import contextlib
import hashlib
import io
import json
import runpy
import shutil
import sys
from pathlib import Path

ROOT=Path(__file__).resolve().parent.parent
sys.path[:0]=[str(ROOT/'공시자료 웹'),str(ROOT/'공시자료 정리 코드'),str(ROOT/'데이터 정리 코드')]
from bridge import validate_xlsx,prepare_year,validate_period,patch_manual,build_report,verify_scope,save
from gas_sfims_pipeline import make_plan,apply_plan
from disclosure_layout import read_header_sheet,project_period
from server_spreadsheets import verify_gas,write_electricity,write_review
from time_series_pipeline import run as run_series
from bems_archive import unpack

JOBS={}
def progress(step,percent):
    try:
        from js import browserProgress
        browserProgress(step,percent)
    except ImportError:pass

def cli(name,args):
    previous=sys.argv[:]
    try:
        sys.argv=[name,*map(str,args)]
        try:
            with contextlib.redirect_stdout(io.StringIO()):runpy.run_path(str(ROOT/'공시자료 정리 코드'/name),run_name='__main__')
        except SystemExit as error:
            if error.code not in (None,0):raise ValueError(f'{name}: {error.code}') from error
    finally:sys.argv=previous

def gas_args(c):return argparse.Namespace(source=c['inputs']['gas'],distribution=c['inputs']['sfims'],integrated=c['outputMaster'],year=c['year'],month=c['month'],source_month=c['sourceMonth'],workdir=c['work'])
def electric_args(c):return [c['summaryOutput'],c['outputMaster'],'--year',c['year'],'--month',c['month'],'--boundary-input',c['inputs']['boundary']]
def digest(file):return hashlib.sha256(Path(file).read_bytes()).hexdigest()

def plan_one(c):
    progress('원본 확인',10)
    for role,file in c['inputs'].items():
        if role in {'master','sfims','summary'}:validate_xlsx(file)
    prepare_year(c);validate_period(c)
    if c['mode']=='gas':
        patch_manual(c);make_plan(gas_args(c));progress('SFIMS 분배 검증',35);verify_gas(c['work'])
    else:
        cli('prepare_electricity_month.py',['--csv-input',c['inputs']['csv'],'--reference-input',c['inputs']['summary'],'--boundary-input',c['inputs']['boundary'],'--year',c['year'],'--month',c['month'],'--json-output',c['calculation']])
        patch_manual(c);progress('전력사용량정리 작성',45)
        with contextlib.redirect_stdout(io.StringIO()):write_electricity(c['inputs']['summary'],c['calculation'],c['summaryOutput'])
        cli('apply_electricity_month_xml.py',electric_args(c))
    report=build_report(c)
    return {'config':c,'report':report,'hashes':{key:digest(c[key]) for key in ['outputMaster','summaryOutput'] if c.get(key)}}

def apply_one(job):
    c=job['config']
    for key,expected in job['hashes'].items():
        if digest(c[key])!=expected:raise ValueError('검토 후 파일이 바뀌었습니다. 다시 계산하세요.')
    if c['mode']=='gas':
        args=gas_args(c);report,target=make_plan(args);apply_plan(args,report,target);verify_gas(c['work'],True)
    else:cli('apply_electricity_month_xml.py',electric_args(c)+['--apply'])
    return verify_scope(c)

def child(parent,mode,master,output):
    c=dict(parent);work=Path(parent['work'])/mode;work.mkdir();c.update(mode=mode,work=str(work),outputMaster=output,manual=parent['manual'][mode],calculation=str(work/'calculation.json'),configPath=str(work/'config.json'),summaryOutput=None if mode=='gas' else parent['summaryOutput'])
    c['inputs']={k:v for k,v in parent['inputs'].items() if k in ({'master','sfims','gas'} if mode=='gas' else {'master','csv','boundary','summary'})};c['inputs']['master']=master;shutil.copyfile(master,output);save(c['configPath'],c);return c

def result_files(job,done=False):
    c=job['config'];files=[]
    if done:files.append({'key':'master','name':f'{c["year"]}년{c["month"]:02}월_통합시트.xlsx','path':c['outputMaster']})
    if c.get('summaryOutput'):files.append({'key':'summary','name':Path(c['summaryOutput']).name,'path':c['summaryOutput']})
    files.append({'key':'review','name':'검토목록.xlsx','path':str(Path(c['work'])/'검토목록.xlsx')})
    if c['mode']!='both':files.append({'key':'csv','name':'동별비교.csv','path':str(Path(c['work'])/'comparison.csv')})
    return files

def dispatch(action,data):
    if action=='layout':
        try:
            def one(mode):
                sheet=read_header_sheet(data['path'],4 if mode=='gas' else 3)
                return {'valid':True,'sheet':sheet['name'],**project_period(sheet['values'],data['year'],data['month'])}
            if data['mode']=='both':
                g,e=one('gas'),one('electricity');return {'valid':True,'gas':g,'electricity':e,'projected':g['projected'] or e['projected']}
            return one(data['mode'])
        except (ValueError,IndexError,KeyError) as error:return {'valid':False,'error':str(error)}
    if action=='unpack':return unpack(data['path'],data['output'])
    if action=='series':return run_series(data)
    if action=='plan':
        c=data;work=Path(c['work']);work.mkdir(parents=True);inputs={}
        for role,original in c['inputs'].items():
            folder=work/'inputs'/role;folder.mkdir(parents=True);file=folder/Path(original).name;shutil.copyfile(original,file);inputs[role]=str(file)
        c['inputs']=inputs;shutil.copyfile(inputs['master'],c['outputMaster']);save(c['configPath'],c)
        if c['mode']=='both':
            g=plan_one(child(c,'gas',inputs['master'],str(work/'gas-stage.xlsx')));apply_one(g)
            e=plan_one(child(c,'electricity',g['config']['outputMaster'],c['outputMaster']))
            report={'combined':True,'year':c['year'],'month':c['month'],'mode':'both','gas':g['report'],'electricity':e['report'],'layout':{'valid':True,'gas':g['report']['layout'],'electricity':e['report']['layout']},'pending':[dict(r,energy=mode) for mode,j in [('gas',g),('electricity',e)] for r in j['report']['pending']]}
            job={'config':c,'report':report,'children':{'gas':g,'electricity':e}}
            save(work/'review.json',report)
        else:job=plan_one(c)
        progress('검토 목록 작성',85);write_review(work);JOBS[c['id']]=job
        return {'report':job['report'],'files':result_files(job)}
    if action=='apply':
        job=JOBS[data['id']];c=job['config'];progress('선택 월 반영',30)
        if c['mode']=='both':
            g,e=job['children']['gas'],job['children']['electricity'];gv=verify_scope(g['config']);ev=apply_one(e)
            verification={'verified':True,'combined':True,'gas':gv,'electricity':ev,'otherMonthsPreserved':True,'otherSheetsPreserved':True}
        else:verification=apply_one(job)
        return {'report':job['report'],'verification':verification,'files':result_files(job,True)}
    raise ValueError('지원하지 않는 작업입니다.')

def run_json(action,body):
    with contextlib.redirect_stdout(io.StringIO()):result=dispatch(action,json.loads(body))
    return json.dumps(result,ensure_ascii=False,allow_nan=False)
