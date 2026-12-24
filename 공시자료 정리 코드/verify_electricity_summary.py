"""Preserve the supplied template package and validate the authored monthly values."""
import copy
import json
import os
import posixpath
import re
import sys
import tempfile
import xml.etree.ElementTree as E
from pathlib import Path
from xml.sax.saxutils import escape
from zipfile import ZipFile
from openpyxl import load_workbook

reference,calculation,output=map(Path,sys.argv[1:4])
data=json.loads(calculation.read_text(encoding='utf-8'))
NS={'m':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
changes={f'C{r}':v for r,v in enumerate(data['raw_values'],3)}
changes.update({f'F{r}':v for r,v in enumerate(data['facility_values'],3)})
changes.update({f'J{r}':v for r,v in enumerate(data['j_values'],3)})
changes.update(C245=data['raw_total'],F14=data['facility_total'],J222=data['disclosure_total'])

# Artifact Tool authored and rendered these values. Preserve the original OOXML
# package and all unrelated tabs/styles while inserting its verified cell results.
with ZipFile(reference) as z:
    metadata=E.fromstring(z.read('xl/workbook.xml'))
    rels=E.fromstring(z.read('xl/_rels/workbook.xml.rels'))
    links={r.attrib['Id']:r.attrib['Target'] for r in rels}
    parts={}
    for sheet in metadata.find('m:sheets',NS):
        rid=sheet.attrib['{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id']
        path=links[rid]
        parts[sheet.attrib['name']]=path.lstrip('/') if path.startswith('/') else posixpath.normpath(posixpath.join('xl',path))
    xml=z.read(parts['Sheet1']).decode('utf-8')
    original_tree=E.fromstring(xml)
    found=set()
    def replace_cell(match):
        raw=match.group()
        address=re.search(r'\br="([A-Z]+\d+)"',raw).group(1)
        if address not in changes:return raw
        found.add(address)
        opening=raw.split('>',1)[0].rstrip('/').strip()
        opening=re.sub(r'\s+t="[^"]*"','',opening)+'>'
        return opening+f'<v>{changes[address]:.16g}</v></c>'
    xml=re.sub(r'<c\b[^>]*?/>|<c\b[^>]*>.*?</c>',replace_cell,xml,flags=re.S)
    assert found==changes.keys(),('Missing cells',changes.keys()-found)
    tree=E.fromstring(xml)
    before={c.attrib['r']:E.tostring(c) for c in original_tree.findall('.//m:sheetData/m:row/m:c',NS)}
    after={c.attrib['r']:E.tostring(c) for c in tree.findall('.//m:sheetData/m:row/m:c',NS)}
    assert before.keys()==after.keys()
    assert all(before[a]==after[a] for a in before if a not in changes)
    for row in tree.findall('m:sheetData/m:row',NS):
        r=row.attrib['r'];assert all(re.sub('[A-Z]','',c.attrib['r'])==r for c in row)
    source_xml=z.read(parts['Sheet2']).decode('utf-8')
    source_tree=E.fromstring(source_xml)
    styles={re.sub(r'\d+','',c.attrib['r']):c.attrib.get('s') for c in source_tree.findall('.//m:row[@r="2"]/m:c',NS)}
    header=re.search(r'<row\b[^>]*\br="1"[^>]*>.*?</row>',source_xml,flags=re.S).group()
    rows=[header]
    for r,record in enumerate(data['source_rows'],2):
        cells=[]
        for col,value in zip('ABCDE',record):
            attr=f' s="{styles[col]}"' if styles.get(col) else ''
            if isinstance(value,(int,float)):
                cells.append(f'<c r="{col}{r}"{attr}><v>{value:.16g}</v></c>')
            else:
                cells.append(f'<c r="{col}{r}"{attr} t="inlineStr"><is><t>{escape(str(value))}</t></is></c>')
        rows.append(f'<row r="{r}">'+''.join(cells)+'</row>')
    source_xml=re.sub(r'<sheetData>.*?</sheetData>','<sheetData>'+''.join(rows)+'</sheetData>',source_xml,flags=re.S)
    source_xml=re.sub(r'<dimension\b[^>]*/>',f'<dimension ref="A1:E{len(rows)}"/>',source_xml,count=1)
    E.fromstring(source_xml)
    fd,temp=tempfile.mkstemp(suffix='.xlsx',dir=output.parent);os.close(fd)
    with ZipFile(temp,'w') as out:
        for info in z.infolist():
            raw=xml.encode('utf-8') if info.filename==parts['Sheet1'] else source_xml.encode('utf-8') if info.filename==parts['Sheet2'] else z.read(info.filename)
            out.writestr(copy.copy(info),raw)
    with ZipFile(temp) as out:
        assert out.testzip() is None
        assert {n for n in z.namelist() if out.read(n)!=z.read(n)}<={parts['Sheet1'],parts['Sheet2']}
os.replace(temp,output)

book=load_workbook(output,read_only=True,data_only=False)
sheet=book['Sheet1']
cells={c.coordinate:c for row in sheet.iter_rows(min_row=1,max_row=245,max_col=10) for c in row if hasattr(c,'coordinate')}
for address,expected in changes.items():
    cell=cells[address]
    assert cell.data_type!='f',('Unexpected formula',address)
    assert isinstance(cell.value,(int,float)),('Not numeric',address)
    assert abs(cell.value-expected)<1e-6,('Saved mismatch',address)
assert abs(sum(cells[f'J{r}'].value for r in range(3,222))-cells['J222'].value)<1e-6
source=book['Sheet2']
actual=list(source.iter_rows(min_row=2,max_row=source.max_row,max_col=5,values_only=True))
actual=[list(r) for r in actual if any(v is not None for v in r)]
assert len(actual)==data['source_records']
assert all(f"{data.get('year',2026)}_{data['month']:02d}" in r[2] for r in actual)
print(json.dumps({'verified_J_rows':219,'source_rows':len(actual),'formula_cells_J':0,'raw_total':cells['C245'].value,'facility_total':cells['F14'].value,'J_total':cells['J222'].value,'template_and_other_tabs_preserved':True,'sample_2_to_9':{str(cells[f'G{r}'].value):cells[f'J{r}'].value for r in range(4,12)},'sample_300':{str(cells[f'G{r}'].value):cells[f'J{r}'].value for r in range(176,184)}},ensure_ascii=False))
book.close()
