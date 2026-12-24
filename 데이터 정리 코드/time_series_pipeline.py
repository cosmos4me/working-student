"""EVS/BEMS CSV reports, extracted from 근로장학.ipynb. No Colab/network calls."""
import argparse
import json
import re
import sys
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import pandas as pd
# Reuse the common file reader; disclosure calculations are never imported.
sys.path.insert(0,str(Path(__file__).resolve().parent.parent/'공시자료 정리 코드'))
from tabular_inputs import data_rows, numeric

NAME_MAP={'111':'1파워','112':'2파워','113':'3파워','114':'관악기숙사','411':'연건1','412':'연건2','413':'연건3','414':'연건4','611':'평창1','612':'평창2','811':'시흥1','812':'시흥2'}
REGION_MAP={'1':'관악','4':'연건','6':'평창','8':'시흥'}
BUILDINGS=['43','56','75']
SPECS={'에너지원별':['시간','전기','태양광'],'용도별':['시간','급탕','냉방','난방']}


def settings_for(mode,settings=None):
    settings={} if settings is None else settings
    if not isinstance(settings,dict):raise ValueError('처리 설정 형식을 확인하세요.')
    if mode=='bems':
        buildings=settings.get('buildings',BUILDINGS)
        if not isinstance(buildings,list) or not buildings or len(set(map(str,buildings)))!=len(buildings) or any(not isinstance(b,str) or not re.fullmatch(r'[1-9]\d{0,3}',b) for b in buildings):raise ValueError('BEMS 대상 동번호는 중복 없이 1개 이상 입력하세요.')
        return {'buildings':buildings}
    result={}
    for key,default,pattern in [('nameMap',NAME_MAP,r'\d{3}'),('regionMap',REGION_MAP,r'\d')]:
        mapping=settings.get(key,default)
        if not isinstance(mapping,dict) or not 1<=len(mapping)<=100:raise ValueError('EVS 이름표는 1~100개가 필요합니다.')
        for code,name in mapping.items():
            if not re.fullmatch(pattern,str(code)) or not isinstance(name,str) or not 1<=len(name)<=40 or name!=name.strip() or re.search(r'[<>:"/\\|?*\x00-\x1f]',name) or name.endswith('.'):raise ValueError('EVS 코드 또는 파일 이름에 사용할 이름을 확인하세요.')
        result[key]=dict(mapping)
    names=list(result['nameMap'].values())+list(result['regionMap'].values())
    if len(set(n.casefold() for n in names))!=len(names):raise ValueError('EVS 장비·지역 출력 이름은 중복될 수 없습니다.')
    excluded=settings.get('excludedCodes',['114'])
    if not isinstance(excluded,list) or len(excluded)>100 or any(not isinstance(c,str) or not re.fullmatch(r'\d{3}',c) for c in excluded):raise ValueError('지역 합계 제외 코드는 3자리 숫자로 입력하세요.')
    result['excludedCodes']=list(dict.fromkeys(excluded))
    return result


def frame(path,required):
    rows=data_rows(path)
    if not rows:raise ValueError('입력 표가 비어 있습니다.')
    headers=[str(c or '').strip().lstrip('\ufeff') for c in rows[0]]
    named=[h for h in headers if h]
    if len(named)!=len(set(named)):raise ValueError('입력 표의 헤더가 중복됩니다.')
    missing=set(required)-set(headers)
    if missing:raise ValueError('필수 열이 없습니다: '+', '.join(sorted(missing)))
    body=[]
    for number,row in enumerate(rows[1:],2):
        if not any(v is not None and str(v).strip() for v in row):continue
        if len(row)>len(headers) and any(v is not None and str(v).strip() for v in row[len(headers):]):
            raise ValueError(f'{number}행의 열 수가 헤더와 다릅니다.')
        body.append(list(row[:len(headers)])+[None]*max(0,len(headers)-len(row)))
    if not body:raise ValueError('입력 표에 데이터가 없습니다.')
    return pd.DataFrame(body,columns=headers)[required].copy()


def dates(values,label):
    try:result=pd.to_datetime(values.astype(str).str.strip(),format='mixed',errors='raise')
    except Exception as e:raise ValueError(f'{label}: 날짜를 읽을 수 없습니다. 원본 날짜 형식을 확인하세요.') from e
    if result.isna().any():raise ValueError(f'{label}: 빈 날짜가 있습니다.')
    try:
        if result.dt.tz is not None:raise ValueError(f'{label}: 시간대가 없는 한국 현지 시각 자료를 사용하세요.')
    except AttributeError as e:raise ValueError(f'{label}: 날짜·시간대 형식이 섞여 있습니다.') from e
    return result


def amounts(series,label,allow_blank=False):
    result=[]
    for index,value in enumerate(series,2):
        if pd.isna(value):value=None
        parsed=numeric(value,f'{label} {index}행')
        if parsed is None and not allow_blank:raise ValueError(f'{label} {index}행의 사용량이 비었습니다.')
        result.append(float(parsed) if parsed is not None else float('nan'))
    values=pd.Series(result,index=series.index,dtype='float64')
    if not values.notna().any():raise ValueError(f'{label}: 유효한 사용량이 없습니다.')
    import numpy as np
    if not np.isfinite(values.dropna()).all():raise ValueError(f'{label}: 사용량 범위를 확인하세요.')
    return values


def hour_key(value):return int(str(value).replace('시',''))


def csv_result(table,path,files,root):
    relative=path.relative_to(root).as_posix()
    if any(f['path'].casefold()==relative.casefold() for f in files):raise ValueError('출력 파일 이름이 겹칩니다. 장비·지역 이름을 확인하세요: '+relative)
    path.parent.mkdir(parents=True,exist_ok=True);table.to_csv(path,encoding='utf-8-sig',index=table.index.name is not None)
    numeric_columns=[c for c in table.columns if str(c).endswith('시')]
    total=float(table[numeric_columns].sum().sum())
    files.append({'path':path.relative_to(root).as_posix(),'rows':len(table),'hours':len(numeric_columns),'total':total})


def period_warnings(times,period,label):
    outside=int((times.dt.strftime('%Y%m')!=period).sum())
    return [f'{label}: 파일명 기준월 외 {outside}행도 노트북과 같이 포함했습니다.'] if outside else []


def ebvs(path,root,period,settings=None):
    options=settings_for('ebvs',settings);name_map=options['nameMap'];region_map=options['regionMap'];excluded=options['excludedCodes']
    df=frame(path,['AE_LOCATION','AE_DATE','AE_VALUE']);count=len(df)
    def location(value):
        if isinstance(value,(int,float)) and not pd.isna(value) and float(value).is_integer():value=str(int(value))
        value=str(value).strip()
        if not re.fullmatch(r'\d{3}',value):raise ValueError(f'EVS 장비 코드가 올바르지 않습니다: {value[:30]}')
        return value
    df['AE_LOCATION']=df['AE_LOCATION'].map(location);df['AE_DATE']=dates(df['AE_DATE'],'EVS');df['AE_VALUE']=amounts(df['AE_VALUE'],'EVS')
    warnings=period_warnings(df['AE_DATE'],period,'EVS')
    hourly=df.groupby(['AE_LOCATION',pd.Grouper(key='AE_DATE',freq='1h')])['AE_VALUE'].sum().reset_index()
    hourly['날짜']=hourly['AE_DATE'].dt.strftime('%Y%m%d');hourly['시간']=hourly['AE_DATE'].dt.hour.astype(str)+'시'
    individual=hourly.pivot(index=['AE_LOCATION','날짜'],columns='시간',values='AE_VALUE')
    hours=sorted(individual.columns,key=hour_key);individual=individual[hours].reset_index();files=[]
    for code in individual['AE_LOCATION'].unique():
        output=individual[individual['AE_LOCATION']==code].drop(columns='AE_LOCATION');name=name_map.get(code,f'{code}번')
        csv_result(output,root/f'{period}_{name}.csv',files,root)
    eligible=hourly[~hourly['AE_LOCATION'].isin(excluded)].copy();eligible['REGION_CODE']=eligible['AE_LOCATION'].str[0]
    if not eligible.empty:
        region=eligible.groupby(['REGION_CODE','날짜','시간'])['AE_VALUE'].sum().reset_index().pivot(index=['REGION_CODE','날짜'],columns='시간',values='AE_VALUE')
        region=region.reindex(columns=hours).reset_index()
        for code in region['REGION_CODE'].unique():
            output=region[region['REGION_CODE']==code].drop(columns='REGION_CODE');name=region_map.get(code,f'지역{code}')
            csv_result(output,root/f'{period}_{name}.csv',files,root)
    source_total=float(df['AE_VALUE'].sum());individual_total=float(hourly['AE_VALUE'].sum());region_total=float(eligible['AE_VALUE'].sum())
    import math
    if not math.isclose(source_total,individual_total,rel_tol=1e-12,abs_tol=1e-6):raise ValueError('EVS 시간별 합계가 원본과 다릅니다.')
    present=set(df['AE_LOCATION']);unknown=present-set(name_map);missing=set(name_map)-present
    if unknown:warnings.append('지정한 이름표에 없는 장비: '+', '.join(sorted(unknown))+' (코드 이름으로 저장)')
    if missing:warnings.append('입력에 없는 장비는 생성하지 않았습니다: '+', '.join(sorted(missing)))
    blank_cells=int(individual[hours].isna().sum().sum())
    if blank_cells:warnings.append(f'개별 CSV의 관측되지 않은 시간 {blank_cells}칸은 빈칸으로 유지했습니다.')
    return {'inputRows':count,'deviceCount':len(present),'fileCount':len(files),'individualTotal':individual_total,'regionTotal':region_total,'firstDate':str(df['AE_DATE'].min()),'lastDate':str(df['AE_DATE'].max()),'warnings':warnings,'files':files,'notes':['지역 합계 제외 코드: '+(', '.join(excluded) or '없음')+' (개별 CSV에는 포함)','이번 작업에 지정한 장비·지역 이름표를 사용했습니다.']}


def bems_parts(name,period):
    match=re.fullmatch(r'(\d{6})_([1-9]\d{0,3})_(에너지원별|용도별)\.(xls|xlsx|csv|tsv)',name,re.I)
    if not match:raise ValueError(f'BEMS 파일명 형식을 확인하세요: {name}. 예: {period}_43_에너지원별.xls')
    if match[1]!=period:raise ValueError(f'BEMS 파일명 연월이 {period}와 다릅니다: {name}')
    return match[2],match[3]


def bems_time(values,label):
    day=[];hour=[]
    for i,value in enumerate(values,2):
        text=str(value).strip();match=re.fullmatch(r'(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})[ T]+(\d{1,2})(?:시|:00(?::00(?:\.0+)?)?)?',text)
        if not match or not 0<=int(match[2])<=24:raise ValueError(f'{label} {i}행 시간 형식 오류: 날짜와 0~24시 정시가 필요합니다.')
        day.append(match[1]);hour.append(f'{int(match[2])}시')
    parsed=dates(pd.Series(day,index=values.index),label)
    return parsed,pd.Series(hour,index=values.index)


def bems(inputs,root,period,settings=None):
    buildings=settings_for('bems',settings)['buildings']
    if len(inputs)!=len(buildings)*2:raise ValueError(f'BEMS는 대상 {len(buildings)}개 동의 에너지원별·용도별 파일 {len(buildings)*2}개가 필요합니다.')
    selected={}
    for item in inputs:
        key=bems_parts(item['name'],period)
        if key in selected:raise ValueError(f'BEMS 파일 역할이 중복됩니다: {key}')
        selected[key]=item['path']
    expected={(b,s) for b in buildings for s in SPECS}
    if selected.keys()!=expected:raise ValueError('BEMS 파일 조합이 올바르지 않습니다.')
    warnings=[];files=[];count=0;comparisons=[];first=[];last=[]
    for building in buildings:
        frames=[];source_totals={}
        for suffix,columns in SPECS.items():
            label=f'{building}동 {suffix}';df=frame(selected[building,suffix],columns);count+=len(df)
            days,hours=bems_time(df['시간'],label);warnings.extend(period_warnings(days,period,label));first.append(str(days.min().date()));last.append(str(days.max().date()))
            df['날짜_only']=days.dt.strftime('%Y%m%d');df['시간_only']=hours;df['월']=days.dt.month.astype(str)+'월'
            for item in columns[1:]:
                df[item]=amounts(df[item],f'{label} {item}',allow_blank=True);source_totals[item]=float(df[item].sum())
                blanks=int(df[item].isna().sum())
                if blanks:warnings.append(f'{label} {item}: 빈 사용량 {blanks}개가 있습니다. 노트북의 합산 규칙을 적용했습니다.')
            frames.append(df)
        combined=pd.concat(frames,axis=0,ignore_index=True);value_cols=[c for c in combined if c not in ['시간','날짜_only','시간_only','월']]
        for month in combined['월'].dropna().unique():
            monthly=combined[combined['월']==month]
            for item in value_cols:
                if monthly[item].dropna().empty:continue
                output=monthly.pivot_table(index='날짜_only',columns='시간_only',values=item,aggfunc='sum')
                output=output[sorted(output.columns,key=hour_key)];csv_result(output,root/f'{building}동'/item/f'{month}.csv',files,root)
        import math
        for item,total in source_totals.items():
            actual=sum(f['total'] for f in files if f['path'].startswith(f'{building}동/{item}/'))
            if not math.isclose(actual,total,rel_tol=1e-12,abs_tol=1e-6):raise ValueError(f'{building}동 {item} 합계가 원본과 다릅니다.')
            comparisons.append({'building':building,'item':item,'total':actual})
    return {'inputRows':count,'buildingCount':len(buildings),'fileCount':len(files),'firstDate':min(first),'lastDate':max(last),'warnings':warnings,'files':files,'totals':comparisons,'notes':['·'.join(buildings)+f'동 × 에너지원별·용도별 {len(inputs)}개 파일을 사용합니다.','노트북과 동일하게 동 > 항목 > 월.csv 구조로 저장합니다.','24시는 노트북과 같이 같은 날짜의 24시 열로 유지합니다.']}


def run(config):
    mode=config['mode'];year=config['year'];month=config['month']
    if mode not in {'ebvs','bems'} or type(year) is not int or type(month) is not int or not 2015<=year<=2100 or not 1<=month<=12:raise ValueError('작업 종류와 기준 연월을 확인하세요.')
    settings=settings_for(mode,config.get('settings'))
    period=f'{year}{month:02}';root=Path(config['work'])/'csv';root.mkdir(parents=True,exist_ok=False)
    if mode=='ebvs':
        if len(config['inputs'])!=1:raise ValueError('EVS는 파일 1개가 필요합니다.')
        report=ebvs(config['inputs'][0]['path'],root,period,settings);zip_name=f'{period}_전력량_종합리포트.zip'
    else:report=bems(config['inputs'],root,period,settings);zip_name=f'{period}_에너지_CSV_계층형리포트.zip'
    output=Path(config['work'])/zip_name
    with ZipFile(output,'w',compression=ZIP_DEFLATED) as z:
        for item in report['files']:z.write(root/item['path'],item['path'])
    with ZipFile(output) as z:
        if z.testzip() is not None or set(z.namelist())!={f['path'] for f in report['files']}:raise ValueError('ZIP 저장 결과가 일치하지 않습니다.')
    report.update({'mode':mode,'period':period,'year':year,'month':month,'settings':settings,'zipName':zip_name,'output':str(output),'inputFiles':[i['name'] for i in config['inputs']]})
    (Path(config['work'])/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2,allow_nan=False),encoding='utf-8')
    return report


if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('config');a=p.parse_args()
    try:
        report=run(json.loads(Path(a.config).read_text(encoding='utf-8')));print(json.dumps({'files':report['fileCount'],'zip':report['zipName']},ensure_ascii=True))
    except Exception as e:print(str(e),file=sys.stderr);raise SystemExit(1)
