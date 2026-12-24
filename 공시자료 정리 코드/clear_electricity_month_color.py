"""Remove only September electricity data-cell background coloring."""
import copy
import os
import re
import tempfile
from pathlib import Path
from zipfile import ZipFile
import xml.etree.ElementTree as E
from collections import Counter
import sys

def remove_month_coloring(xml,style_xml,column='DJ'):
    styles=E.fromstring(style_xml)
    xfs=styles.find('m:cellXfs',NS)
    original_count=len(xfs)
    replacements={};appended=[]
    for cell in E.fromstring(xml).findall('.//m:sheetData/m:row/m:c',NS):
        address=cell.attrib['r']
        if not re.fullmatch(rf'{column}\d+',address):continue
        row=int(address[len(column):])
        if not (3<=row<=221 or 228<=row<=232):continue
        index=int(cell.attrib.get('s','0'))
        xf=xfs[index]
        if xf.attrib.get('fillId','0')=='0':continue
        if index not in replacements:
            clone=copy.deepcopy(xf);clone.attrib['fillId']='0'
            canonical=E.tostring(clone)
            existing=next((i for i,item in enumerate(xfs) if E.tostring(item)==canonical),None)
            if existing is None:
                existing=len(xfs);xfs.append(clone)
                E.register_namespace('',NS['m'])
                appended.append(E.tostring(clone,encoding='unicode'))
            replacements[index]=existing
    def update(match):
        cell=match.group();address=re.search(r'\br="([A-Z]+\d+)"',cell).group(1)
        if not re.fullmatch(rf'{column}\d+',address):return cell
        row=int(address[len(column):])
        if not (3<=row<=221 or 228<=row<=232):return cell
        style=re.search(r'\bs="(\d+)"',cell)
        if style and int(style[1]) in replacements:
            cell=re.sub(r'\bs="\d+"',f's="{replacements[int(style[1])]}"',cell,count=1)
        return cell
    result=re.sub(r'<c\b[^>]*?/>|<c\b[^>]*>.*?</c>',update,xml,flags=re.S)
    result=re.sub(rf'<conditionalFormatting\b[^>]*\bsqref="{column}3:{column}221"[^>]*>.*?</conditionalFormatting>','',result,flags=re.S)
    if appended:
        style_xml=re.sub(r'(<cellXfs\b[^>]*\bcount=")\d+("[^>]*>)',lambda m:m[1]+str(original_count+len(appended))+m[2],style_xml,count=1)
        style_xml=style_xml.replace('</cellXfs>',''.join(appended)+'</cellXfs>',1)
    E.fromstring(style_xml)
    return result,style_xml

PATH=Path(__file__).resolve().parent.parent/'전기'/'(에너지사용정보공시용)202609_통합시트_20261022가스.xlsx'
NS={'m':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
def main():
  with ZipFile(PATH) as z:
    part='xl/worksheets/sheet4.xml'
    xml=z.read(part).decode('utf-8');sheet=E.fromstring(xml)
    styles=E.fromstring(z.read('xl/styles.xml'))
    xfs=styles.find('m:cellXfs',NS)
    data_cells=[c for c in sheet.findall('.//m:sheetData/m:row/m:c',NS) if re.fullmatch(r'DJ\d+',c.attrib['r']) and 3<=int(c.attrib['r'][2:])<=221]
    updated,style_xml=remove_month_coloring(xml,z.read('xl/styles.xml').decode('utf-8'))
    final=E.fromstring(updated)
    before={c.attrib['r']:c for c in sheet.findall('.//m:sheetData/m:row/m:c',NS)}
    after={c.attrib['r']:c for c in final.findall('.//m:sheetData/m:row/m:c',NS)}
    assert before.keys()==after.keys()
    for address,cell in before.items():
        new=after[address]
        assert [E.tostring(v) for v in cell]==[E.tostring(v) for v in new],address
        if not re.fullmatch(r'DJ\d+',address) or not 3<=int(address[2:])<=221:assert E.tostring(cell)==E.tostring(new),address
    final_styles=E.fromstring(style_xml).find('m:cellXfs',NS)
    assert all(final_styles[int(after[c.attrib['r']].attrib.get('s','0'))].attrib.get('fillId','0')=='0' for c in data_cells)
    fd,temp=tempfile.mkstemp(suffix='.xlsx',dir=PATH.parent);os.close(fd)
    try:
        with ZipFile(temp,'w') as out:
            for info in z.infolist():
                raw=updated.encode('utf-8') if info.filename==part else style_xml.encode('utf-8') if info.filename=='xl/styles.xml' else z.read(info.filename)
                out.writestr(copy.copy(info),raw)
        with ZipFile(temp) as out:
            assert out.testzip() is None
            assert set(n for n in z.namelist() if out.read(n)!=z.read(n))<={part,'xl/styles.xml'}
    except Exception:os.unlink(temp);raise
  try:os.replace(temp,PATH)
  except Exception:os.unlink(temp);raise
  print('Removed September conditional fill and 13 inherited cell fills; values and number formats unchanged')

if __name__=='__main__':main()
