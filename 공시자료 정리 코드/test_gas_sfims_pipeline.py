"""Pure unit tests: never modify any Excel file."""
import unittest
import json
import tempfile
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from gas_sfims_pipeline import aggregate, apply_plan, column, evaluate, norm


class GasRulesTest(unittest.TestCase):
    def test_month_columns(self):
        self.assertEqual(column(7 + 2 * (9 - 1)), 'W')
        self.assertEqual(column(4 + 2 * (9 - 1)), 'T')
        self.assertEqual(column(5 + 2 * (9 - 1)), 'U')
        self.assertEqual(column(105 + 9), 'DJ')
        self.assertEqual(column(105 + 10), 'DK')

    def test_building_keys_and_aggregation(self):
        self.assertEqual(norm(' 43-2 '), '43_2')
        sheet = {'values': {'C3':'43-2', 'W3':Decimal('1.2'), 'C4':'43_2', 'W4':Decimal('2.3'), 'C5':'7', 'W5':Decimal(0)}}
        self.assertEqual(aggregate(sheet, 'W'), {'43_2':Decimal('3.5'), '7':Decimal(0)})

    def test_allocation_preserves_group_total(self):
        inputs = {'T28':Decimal('22989.232'), 'C28':Decimal('6206.47'), 'C29':Decimal('4440.58')}
        a = evaluate('=T$28*($C$28/($C$28+$C$29))', inputs)
        b = evaluate('=T$28*($C$29/($C$28+$C$29))', inputs)
        self.assertLess(abs(a + b - inputs['T28']), Decimal('0.000001'))
        self.assertAlmostEqual(float(b), 9588.151068564532)

    def test_sum_with_range_and_extra_reference(self):
        inputs = {'C3':Decimal(1), 'C4':Decimal(2), 'C7':Decimal(3), 'T3':Decimal(9)}
        self.assertEqual(evaluate('=T$3*$C$4/SUM($C$3:$C$4,$C$7)', inputs), Decimal(3))

    def test_invalid_formula_is_rejected(self):
        with self.assertRaises((AssertionError, KeyError, ValueError)):
            evaluate('=IF(T3>0,1,0)', {'T3':Decimal(2)})

    def test_stale_verification_cannot_write(self):
        with tempfile.TemporaryDirectory() as directory:
            Path(directory, 'artifact_check.json').write_text(json.dumps({'validated': 2, 'source_total': '10', 'fingerprint': 'old'}), encoding='utf-8')
            report = {'build': [1, 2], 'source_total': '10', 'fingerprint': 'new'}
            with self.assertRaisesRegex(AssertionError, 'Inputs changed'):
                apply_plan(SimpleNamespace(workdir=directory), report, {})


if __name__ == '__main__':
    unittest.main()
