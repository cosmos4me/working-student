"""Read selected gas sheets, verify SFIMS allocations, and patch one month only.

No workbook is saved with openpyxl. Only its formula translator is used to
expand Excel shared formulas; ZIP members outside the selected sheet survive.
"""
import argparse
import ast
import copy
import hashlib
import json
import os
import posixpath
import re
import tempfile
from decimal import Decimal
from pathlib import Path
from collections import defaultdict
from zipfile import ZipFile
import xml.etree.ElementTree as ET
from openpyxl.formula.translate import Translator
from disclosure_layout import resolve_period

NS = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
RID = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id'


def column(n):
    out = ''
    while n:
        n, r = divmod(n - 1, 26)
        out = chr(65 + r) + out
    return out


def norm(value):
    return re.sub(r'\.0$', '', str(value or '').strip().replace('-', '_'))


def read_sheet(path, *, index=None, name=None):
    with ZipFile(path) as archive:
        sheets = ET.fromstring(archive.read('xl/workbook.xml')).find('m:sheets', NS)
        sheet = next(s for s in sheets if s.attrib['name'] == name) if name else sheets[index]
        rels = {r.attrib['Id']: r.attrib['Target'] for r in ET.fromstring(archive.read('xl/_rels/workbook.xml.rels'))}
        target = rels[sheet.attrib[RID]]
        part = target.lstrip('/') if target.startswith('/') else posixpath.normpath('xl/' + target)
        strings = [''.join(t.text or '' for t in node.findall('.//m:t', NS)) for node in ET.fromstring(archive.read('xl/sharedStrings.xml'))] if 'xl/sharedStrings.xml' in archive.namelist() else []
        xml = archive.read(part).decode('utf-8')
    tree = ET.fromstring(xml)
    cells = {c.attrib['r']: c for c in tree.findall('m:sheetData/m:row/m:c', NS)}
    values, formulas, masters = {}, {}, {}
    for address, cell in cells.items():
        kind = cell.attrib.get('t')
        v = cell.findtext('m:v', namespaces=NS)
        if kind == 'inlineStr':
            value = ''.join(t.text or '' for t in cell.findall('.//m:t', NS))
        elif v is None:
            value = None
        elif kind == 's':
            value = strings[int(v)]
        elif kind in ('str', 'e'):
            value = v
        else:
            value = Decimal(v)
        values[address] = value
        formula = cell.find('m:f', NS)
        if formula is not None and formula.text:
            formulas[address] = '=' + formula.text
            if formula.attrib.get('t') == 'shared':
                masters[formula.attrib['si']] = (address, formulas[address])
    for address, cell in cells.items():
        f = cell.find('m:f', NS)
        if f is not None and f.attrib.get('t') == 'shared' and not f.text:
            origin, formula = masters[f.attrib['si']]
            formulas[address] = Translator(formula, origin=origin).translate_formula(address)
    return {'name': sheet.attrib['name'], 'part': part, 'xml': xml, 'tree': tree, 'cells': cells, 'values': values, 'formulas': formulas}


def inspect_distribution(path, year=2026):
    sheet = read_sheet(path, name=f'{year}년')
    values, formulas = sheet['values'], sheet['formulas']
    headers = {a: v for a, v in values.items() if int(re.search(r'\d+', a)[0]) <= 2 and len(re.sub(r'\d+', '', a)) == 1}
    focus = {'22', '23', '73', '103', '125', '126', '127', '301', '302', '310', '330', '900', '901', '902', '903', '904', '905', '906', '920', '921', '922', '923', '924', '925', '926', '940', '942'}
    rows = []
    for r in range(3, 222):
        code = norm(values.get(f'A{r}'))
        if code in focus:
            rows.append({'row': r, 'code': code, 'name': values.get(f'B{r}'), 'area': values.get(f'C{r}'), 'R': values.get(f'R{r}'), 'S': formulas.get(f'S{r}', values.get(f'S{r}')), 'T': values.get(f'T{r}'), 'U': formulas.get(f'U{r}', values.get(f'U{r}'))})
    print(json.dumps({'sheet': sheet['name'], 'headers': headers, 'focus': rows}, ensure_ascii=True, default=str, indent=2))


def number(value):
    if value is None:
        return Decimal(0)
    if not isinstance(value, Decimal):
        raise ValueError(f'Expected numeric cell, got {value!r}')
    return value


def aggregate(sheet, usage_column):
    result = defaultdict(Decimal)
    for address, code in sheet['values'].items():
        if not re.fullmatch(r'C\d+', address):
            continue
        code = norm(code)
        if re.fullmatch(r'\d+(?:_\d+)?', code):
            result[code] += number(sheet['values'].get(usage_column + address[1:]))
    return dict(result)


def evaluate(formula, inputs):
    """Evaluate only verified basic arithmetic and SUM, without Python eval."""
    def ref(address):
        return inputs[address.replace('$', '')]

    def sum_args(match):
        total = Decimal(0)
        for arg in match[1].split(','):
            ends = arg.strip().replace('$', '').split(':')
            if len(ends) == 1:
                total += ref(ends[0])
            else:
                a, b = [re.fullmatch(r'([A-Z]+)(\d+)', e) for e in ends]
                assert a and b and a[1] == b[1], arg
                total += sum((ref(f'{a[1]}{r}') for r in range(int(a[2]), int(b[2]) + 1)), Decimal(0))
        return str(total)

    expression = re.sub(r'SUM\(([^()]*)\)', sum_args, formula.lstrip('='), flags=re.I)
    expression = re.sub(r'\$?[A-Z]+\$?\d+', lambda m: str(ref(m[0])), expression)
    assert re.fullmatch(r'[\dEe+*/().\s-]+', expression), formula
    tree = ast.parse(expression, mode='eval')

    def calculate(node):
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
            return Decimal(ast.get_source_segment(expression, node))
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
            return -calculate(node.operand) if isinstance(node.op, ast.USub) else calculate(node.operand)
        if isinstance(node, ast.BinOp):
            a, b = calculate(node.left), calculate(node.right)
            if isinstance(node.op, ast.Add): return a + b
            if isinstance(node.op, ast.Sub): return a - b
            if isinstance(node.op, ast.Mult): return a * b
            if isinstance(node.op, ast.Div): return a / b
        raise ValueError(f'Unsupported formula: {formula}')

    return calculate(tree.body)


def make_plan(args):
    from tabular_inputs import gas_source
    source = gas_source(args.source, args.source_month)
    year = getattr(args, 'year', 2026)
    distribution = read_sheet(args.distribution, name=f'{year}년')
    target = read_sheet(args.integrated, index=4)
    assert target['name'].startswith('05.') and '가스' in target['name']
    month = args.month
    assert 2 <= month <= 12 and 2 <= args.source_month <= 12
    raw_col, previous_raw_col = column(7 + 2 * (args.source_month - 1)), column(7 + 2 * (args.source_month - 2))
    layout = resolve_period(target['values'],year,month)
    target_col, previous_target_col = layout['targetColumn'], layout['previousColumn']
    raw = aggregate(source, raw_col)
    previous_raw = aggregate(source, previous_raw_col)
    codes = {r: norm(distribution['values'].get(f'A{r}')) or norm(distribution['values'].get(f'B{r}')) for r in range(3, 222)}
    assert len(set(codes.values())) == len(codes) and all(codes.values()), 'Missing/duplicate SFIMS building codes'
    assert raw.keys() <= set(codes.values()), ('Unmapped original buildings', raw.keys() - set(codes.values()))
    separate = {'43_2', '56_1', '303'}
    calculations, build = {}, []
    for period, totals in [(month - 1, previous_raw), (month, raw)]:
        input_col, output_col = column(4 + 2 * (period - 1)), column(5 + 2 * (period - 1))
        assert f'{period}월' in str(distribution['values'].get(input_col + '1'))
        inputs = {f'C{r}': number(distribution['values'].get(f'C{r}')) for r in codes}
        inputs.update({f'{input_col}{r}': totals.get(code, Decimal(0)) for r, code in codes.items()})
        calculated = {}
        for r, code in codes.items():
            # User-confirmed exception: culture hall never shares Kyujanggak's meter.
            if code == '73':
                assert inputs[f'{input_col}{r}'] == 0, 'Culture hall has new raw usage: review before keeping it zero'
                formula = '=0'
            elif code == '103':
                formula = f'={input_col}{r}'
            else:
                formula = distribution['formulas'].get(f'{output_col}{r}')
            if not formula:
                assert inputs[f'{input_col}{r}'] == 0, ('Unallocated nonzero SFIMS input', output_col, r, code)
                assert number(distribution['values'].get(f'{output_col}{r}')) == 0, ('Unexpected fixed SFIMS output', output_col, r, code)
                formula = '=0'
            calculated[code] = evaluate(formula, inputs)
            build.append({'row': r, 'code': code, 'period': period, 'input_col': input_col, 'output_col': output_col, 'input': float(inputs[f'{input_col}{r}']), 'area': float(inputs[f'C{r}']), 'formula': formula, 'expected': float(calculated[code])})
        assert abs(sum(calculated.values()) - sum(totals.values())) < Decimal('0.000001'), 'Allocation changed overall source total'
        calculations[period] = calculated

    changes, comparison, failures, matched, pending = {}, [], [], set(), []
    for r in range(3, 222):
        code = norm(target['values'].get(f'{layout["buildingColumn"]}{r}')) or norm(target['values'].get(f'{layout["nameColumn"]}{r}'))
        assert code in calculations[month] and code not in matched, ('Unknown/duplicate target building', r, code)
        matched.add(code)
        before = number(target['values'].get(f'{previous_target_col}{r}'))
        current = number(target['values'].get(f'{target_col}{r}'))
        historical = calculations[month - 1][code]
        if code not in separate and abs(before - historical) > Decimal('0.000001'):
            failures.append({'code': code, 'previous_actual': str(before), 'previous_recreated': str(historical)})
        new = calculations[month][code]
        if code in separate:
            pending.append({'code': code, 'existing_current_value': str(current), 'previous_value': str(before), 'status': 'separate_current_month_confirmation_required'})
            new = current  # Never carry last month's separately received values forward.
        else:
            changes[f'{target_col}{r}'] = new
        rate = (new - before) / before * 100 if before else None
        comparison.append({'row': r, 'code': code, 'previous': str(before), 'old_current': str(current), 'current': str(new), 'rate_pct': float(rate) if rate is not None else None, 'pending': code in separate})
    assert not failures, ('Historical SFIMS result does not reproduce previous month', failures)
    assert matched == set(codes.values()), 'SFIMS/target code sets differ'
    row_total = sum((Decimal(d['current']) for d in comparison), Decimal(0))
    exact_total = sum(raw.values()) + sum((Decimal(d['existing_current_value']) - calculations[month][d['code']] for d in pending), Decimal(0))
    assert abs(row_total - exact_total) < Decimal('0.000001')
    changes[f'{target_col}222'] = exact_total
    report = {'source': str(Path(args.source).resolve()), 'distribution': str(Path(args.distribution).resolve()), 'integrated': str(Path(args.integrated).resolve()), 'sheet': target['name'], 'part': target['part'], 'source_column': raw_col, 'target_column': target_col, 'sfims_input_column': column(4 + 2 * (month - 1)), 'sfims_output_column': column(5 + 2 * (month - 1)), 'previous_month_validated_rows': len(comparison) - len(separate), 'source_total': str(sum(raw.values())), 'allocated_total': str(changes[f'{target_col}222']), 'pending': pending, 'missing': [d for d in comparison if Decimal(d['previous']) > 0 and Decimal(d['current']) == 0], 'over20': [d for d in comparison if d['rate_pct'] is not None and abs(d['rate_pct']) > 20], 'changed': [d for d in comparison if d['old_current'] != d['current']], 'rows': comparison, 'changes': {a: str(v) for a, v in changes.items()}, 'build': build}
    report.update({'year':year,'month':month,'layout':layout,'previous_target_column':previous_target_col,'building_column':layout['buildingColumn'],'name_column':layout['nameColumn']})
    report['changed'] = [d for d in comparison if Decimal(d['old_current']) != Decimal(d['current'])]
    report['fingerprint'] = hashlib.sha256(json.dumps({'build': build, 'changes': report['changes'], 'source_column': raw_col, 'target_column': target_col, 'target_xml': target['xml'], 'source_path': report['source'], 'target_path': report['integrated']}, sort_keys=True, ensure_ascii=True).encode()).hexdigest()
    workdir = Path(args.workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    (workdir / 'plan.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    # Isolate only the requested sheet for artifact-tool style/render verification.
    # Other worksheets are not parsed or imported.
    write_preview_projection(args.integrated, target, workdir / 'gas_before.xlsx')
    return report, target


def write_preview_projection(path, sheet, output):
    content_types = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>'
    workbook = f'<workbook xmlns="{NS["m"]}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Gas" sheetId="1" r:id="rId1"/></sheets></workbook>'
    relationships = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>'
    package_rels = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
    with ZipFile(path) as source, ZipFile(output, 'w') as out:
        out.writestr('[Content_Types].xml', content_types)
        out.writestr('_rels/.rels', package_rels)
        out.writestr('xl/workbook.xml', workbook)
        out.writestr('xl/_rels/workbook.xml.rels', relationships)
        # Relationship-driven drawings outside the reviewed data view are omitted.
        xml = re.sub(r'<(?:drawing|legacyDrawing|legacyDrawingHF)\b[^>]*/>', '', sheet['xml'])
        out.writestr('xl/worksheets/sheet1.xml', xml)
        for part in ['xl/styles.xml', 'xl/sharedStrings.xml']:
            if part in source.namelist(): out.writestr(part, source.read(part))


def apply_plan(args, report, sheet):
    workdir = Path(args.workdir)
    artifact_check = json.loads((workdir / 'artifact_check.json').read_text(encoding='utf-8'))
    assert artifact_check['validated'] == len(report['build']) and artifact_check['source_total'] == report['source_total'], 'Independent calculation not verified'
    assert artifact_check.get('fingerprint') == report['fingerprint'], 'Inputs changed after verification; run planning/calculation again'
    changes = report['changes']
    found = set()

    def replace(match):
        cell = match[0]
        address = re.search(r'\br="([A-Z]+\d+)"', cell)[1]
        if address not in changes: return cell
        found.add(address)
        opening = re.sub(r'\s+t="[^"]*"', '', cell.split('>', 1)[0].rstrip('/')) + '>'
        formula = re.search(r'<f\b[^>]*?/>|<f\b[^>]*>.*?</f>', cell, flags=re.S) if address.endswith('222') else None
        return opening + (formula[0] if formula else '') + f'<v>{changes[address]}</v></c>'

    updated = re.sub(r'<c\b[^>]*?/>|<c\b[^>]*>.*?</c>', replace, sheet['xml'], flags=re.S)
    assert found == changes.keys(), ('Target cells absent', changes.keys() - found)
    before = {c.attrib['r']: ET.tostring(c) for c in sheet['cells'].values()}
    result = ET.fromstring(updated)
    after = {c.attrib['r']: ET.tostring(c) for c in result.findall('m:sheetData/m:row/m:c', NS)}
    assert before.keys() == after.keys()
    assert all(before[a] == after[a] for a in before if a not in changes), 'Other cells changed'
    # Existing cell styles, including zero-as-dash formats, remain byte-for-byte.
    assert all(sheet['cells'][a].attrib == result.find(f'.//m:c[@r="{a}"]', NS).attrib for a in changes)
    for address, value in changes.items():
        assert Decimal(result.findtext(f'.//m:c[@r="{address}"]/m:v', namespaces=NS)) == Decimal(value)
    path = Path(args.integrated)
    assert read_sheet(path, index=4)['xml'] == sheet['xml'], 'Target changed during processing; no file written'
    backup = workdir / (path.name + '.before.bak')
    if not backup.exists():
        import shutil
        shutil.copy2(path, backup)
    fd, temp = tempfile.mkstemp(suffix='.xlsx', dir=path.parent)
    os.close(fd)
    try:
        with ZipFile(path) as original, ZipFile(temp, 'w') as out:
            for info in original.infolist():
                out.writestr(copy.copy(info), updated.encode('utf-8') if info.filename == sheet['part'] else original.read(info.filename))
        with ZipFile(path) as original, ZipFile(temp) as saved:
            assert saved.testzip() is None
            assert original.namelist() == saved.namelist()
            modified = [p for p in original.namelist() if original.read(p) != saved.read(p)]
            assert set(modified) <= {sheet['part']}, ('Out-of-scope package changes', modified)
        os.replace(temp, path)
    finally:
        if os.path.exists(temp): os.unlink(temp)
    saved = read_sheet(path, index=4)
    assert all(saved['values'][a] == Decimal(v) for a, v in changes.items())
    write_preview_projection(path, saved, workdir / 'gas_after.xlsx')
    report['saved'] = str(path.resolve())
    report['only_modified_package_part'] = sheet['part']
    (workdir / 'verification.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--distribution', required=True)
    parser.add_argument('--source')
    parser.add_argument('--integrated')
    parser.add_argument('--month', type=int, help='Actual disclosure month, independent of filenames')
    parser.add_argument('--year', type=int, default=2026, help='Usage year matching the template and SFIMS year sheet')
    parser.add_argument('--source-month', type=int, help='Raw data column month; never shift automatically')
    parser.add_argument('--workdir', help='Run-specific verification directory')
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if not args.source:
        inspect_distribution(args.distribution, args.year)
    else:
        if not args.integrated or args.month is None or args.source_month is None or not args.workdir:
            parser.error('--source requires --integrated, --month, --source-month and --workdir')
        report, target = make_plan(args)
        if args.apply: apply_plan(args, report, target)
        print(json.dumps({k: v for k, v in report.items() if k not in {'build', 'changes', 'rows', 'over20', 'changed'}}, ensure_ascii=True, indent=2))
        print(json.dumps({'over20_count': len(report['over20']), 'changed_count': len(report['changed']), 'focus': [d for d in report['rows'] if d['code'] in {'23', '902', '920', '921', '922', '923', '924', '925', '926', '73', '103'}]}, ensure_ascii=True, indent=2))
