"""Validate and unpack one BEMS ZIP into a new, application-owned folder."""
import argparse
import json
import re
import stat
import unicodedata
from pathlib import Path, PurePosixPath
from zipfile import ZipFile, BadZipFile, ZIP_STORED, ZIP_DEFLATED

MAX_FILE=32*1024*1024
MAX_TOTAL=6*MAX_FILE
PATTERN=re.compile(r'(\d{4})(0[1-9]|1[0-2])_([1-9]\d{0,3})_(에너지원별|용도별)\.(xls|xlsx|csv|tsv)',re.I)


def decoded_name(info):
    name=info.filename
    if not info.flag_bits&0x800:
        try:name=name.encode('cp437').decode('cp949')
        except (UnicodeEncodeError,UnicodeDecodeError):pass
    return unicodedata.normalize('NFC',name.replace('\\','/'))


def unpack(archive,destination):
    target=Path(destination)
    with ZipFile(archive) as z:
        if len(z.infolist())>100:raise ValueError('ZIP 안의 항목이 너무 많습니다. BEMS 자료 6개만 압축하세요.')
        selected=[];seen=set();periods=set();roles=set();total=0
        for info in z.infolist():
            if '\x00' in info.orig_filename:raise ValueError('ZIP 파일명에 잘못된 문자가 있습니다.')
            name=decoded_name(info);parts=PurePosixPath(name).parts
            if not parts or name.startswith('/') or any(p in {'.','..'} or ':' in p for p in parts):raise ValueError('ZIP 내부 경로가 올바르지 않습니다.')
            if stat.S_ISLNK(info.external_attr>>16):raise ValueError('ZIP 안의 바로가기 파일은 지원하지 않습니다.')
            if info.is_dir():continue
            if '__MACOSX' in parts or parts[-1].startswith('._') or parts[-1] in {'.DS_Store','Thumbs.db'}:continue
            if info.flag_bits&1:raise ValueError('암호가 없는 ZIP 파일을 선택하세요.')
            if info.compress_type not in {ZIP_STORED,ZIP_DEFLATED}:raise ValueError('일반 ZIP 압축으로 다시 저장하세요.')
            base=parts[-1];match=PATTERN.fullmatch(base)
            if not match:raise ValueError('ZIP 안의 BEMS 파일명을 확인하세요: '+base[:120])
            if not 2015<=int(match[1])<=2100:raise ValueError('ZIP 파일명 연도는 2015~2100년이어야 합니다.')
            role=(match[3],match[4]);key=base.casefold()
            if key in seen or role in roles:raise ValueError('ZIP 안에 같은 동·종류의 파일이 중복됐습니다.')
            seen.add(key);roles.add(role);periods.add(match[1]+match[2])
            if not 0<info.file_size<=MAX_FILE:raise ValueError('ZIP 내부 파일은 각각 0바이트 초과, 32MB 이하여야 합니다.')
            total+=info.file_size
            if total>MAX_TOTAL:raise ValueError('ZIP을 푼 전체 크기는 192MB 이하여야 합니다.')
            selected.append((info,base))
        if len(selected)!=6:raise ValueError('ZIP 안에 BEMS 원본 파일 6개가 필요합니다.')
        if len(periods)!=1:raise ValueError('ZIP 안의 파일 6개는 연월이 같아야 합니다.')
        buildings=sorted({role[0] for role in roles},key=int)
        if len(buildings)!=3 or roles!={(b,s) for b in buildings for s in ['에너지원별','용도별']}:raise ValueError('ZIP 안에는 3개 동의 에너지원별·용도별 자료가 각각 필요합니다.')
        target.mkdir(parents=True,exist_ok=False);files=[]
        for info,base in selected:
            # Never extract archive paths. Validated basenames go into our own new folder.
            contents=z.read(info)
            if len(contents)!=info.file_size or len(contents)>MAX_FILE:raise ValueError('ZIP 내부 파일 크기를 확인할 수 없습니다.')
            output=target/base;output.write_bytes(contents);files.append({'name':base,'path':str(output),'size':len(contents)})
    return {'period':next(iter(periods)),'buildings':buildings,'files':files}


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('archive');parser.add_argument('destination');args=parser.parse_args()
    try:print(json.dumps(unpack(args.archive,args.destination),ensure_ascii=True))
    except (ValueError,BadZipFile,RuntimeError,OSError,NotImplementedError) as e:parser.exit(1,str(e)+'\n')
