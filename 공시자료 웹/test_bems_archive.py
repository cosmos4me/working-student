"""BEMS archive ingestion, including Korean Windows ZIP names."""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile, ZipInfo, BadZipFile
sys.path.insert(0,str(Path(__file__).resolve().parent.parent/'데이터 정리 코드'))
from bems_archive import unpack


class LegacyInfo(ZipInfo):
    def _encodeFilenameFlags(self):return self.filename.encode('cp949'),self.flag_bits&~0x800


class ArchiveTests(unittest.TestCase):
    def setUp(self):self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name)
    def tearDown(self):self.tmp.cleanup()
    def names(self):return [f'202611_{b}_{s}.xls' for b in ['43','56','75'] for s in ['에너지원별','용도별']]
    def archive(self,names,legacy=False):
        p=self.root/'input.zip'
        with ZipFile(p,'w') as z:
            for name in names:z.writestr(LegacyInfo(name) if legacy else name,b'original')
        return p
    def test_nested_files_and_harmless_metadata(self):
        p=self.archive(['자료/'+n for n in self.names()]+['__MACOSX/._file','.DS_Store'])
        report=unpack(p,self.root/'out');self.assertEqual(report['period'],'202611');self.assertEqual(len(report['files']),6)
        self.assertEqual({f['name'] for f in report['files']},set(self.names()))
        for f in report['files']:self.assertEqual(Path(f['path']).read_bytes(),b'original');self.assertEqual(Path(f['path']).parent,self.root/'out')
    def test_legacy_cp949_korean_filenames(self):
        report=unpack(self.archive(self.names(),legacy=True),self.root/'out');self.assertEqual({f['name'] for f in report['files']},set(self.names()))
    def test_missing_and_duplicate_roles(self):
        with self.assertRaisesRegex(ValueError,'2개'):unpack(self.archive(self.names()[:5]),self.root/'out')
        names=self.names();names[-1]=names[0].replace('.xls','.csv')
        with self.assertRaisesRegex(ValueError,'중복'):unpack(self.archive(names),self.root/'out')
        self.assertFalse((self.root/'out').exists())
    def test_mixed_month_and_unexpected_file(self):
        names=self.names();names[-1]=names[-1].replace('202611','202612')
        with self.assertRaisesRegex(ValueError,'연월'):unpack(self.archive(names),self.root/'out')
        with self.assertRaisesRegex(ValueError,'파일명'):unpack(self.archive(self.names()+['readme.txt']),self.root/'out')
    def test_additional_or_single_building_zip_requires_both_sources(self):
        names=self.names()+[f'202611_902_{s}.csv' for s in ['에너지원별','용도별']]
        report=unpack(self.archive(names),self.root/'four');self.assertEqual(report['buildings'],['43','56','75','902']);self.assertEqual(len(report['files']),8)
        report=unpack(self.archive(names[-2:]),self.root/'one');self.assertEqual(report['buildings'],['902']);self.assertEqual(len(report['files']),2)
    def test_path_traversal_and_links_rejected(self):
        with self.assertRaisesRegex(ValueError,'경로'):unpack(self.archive(['../'+self.names()[0]]+self.names()[1:]),self.root/'out')
        p=self.archive(self.names())
        with ZipFile(p,'a') as z:
            info=ZipInfo('link');info.create_system=3;info.external_attr=0o120777<<16;z.writestr(info,'target')
        with self.assertRaisesRegex(ValueError,'바로가기'):unpack(p,self.root/'out')
    def test_size_limits_and_corrupt_crc(self):
        p=self.archive(self.names())
        with patch('bems_archive.MAX_FILE',2):
            with self.assertRaisesRegex(ValueError,'32MB'):unpack(p,self.root/'out')
        p.write_bytes(p.read_bytes().replace(b'original',b'corrupt!',1))
        with self.assertRaises(BadZipFile):unpack(p,self.root/'out')


if __name__=='__main__':unittest.main()
