import importlib.util
import unittest
from pathlib import Path

spec=importlib.util.spec_from_file_location('exporter',Path(__file__).resolve().parents[1]/'scripts/export-economy-finance.py')
exporter=importlib.util.module_from_spec(spec)
spec.loader.exec_module(exporter)

class EconomyExportTest(unittest.TestCase):
    def fixture(self):
        config=[['',0] for _ in range(35)]
        for row,label,number in [(14,'Aliquota',.15),(15,'Coefficiente',.67),(16,'INPS',.16),(22,'Contributi minimi',2700),(25,'Aliquota IVS effettiva',.156),(28,'Reddito minimale proporzionato',17000)]:
            config[row-1]=[label,number]
        # 2026-11-07; numeric Sheets values avoid locale currency parsing.
        forecast=[[],['Aggiornamento',46333],['Soglia',80000],['Incassato',10000]]
        invoices=[['Header'],['1/2026',46200,'Client','Description',100,0,0,0,0,'Pagata'],['',46400,'Client','Description',900,0,0,0,0,'Pagata']]
        taxes=[['Header'],['','INPS rata',0,0,500,'Pagata'],['','INAIL',0,0,80,'Pagata']]
        return config,invoices,taxes,forecast

    def test_uses_dated_fiscozen_input_not_paid_status_sum(self):
        result=exporter.build_export(*self.fixture(),'2026-11-30')
        p=result['profiles'][0]
        self.assertEqual(p['annualReceipts'],10000)
        self.assertEqual(p['deductiblePaidContributions'],500)
        self.assertAlmostEqual(p['reserveRate'],.2077)
        self.assertEqual(p['mode'],'reserve')
        self.assertTrue(any('numero fattura mancante' in x for x in result['issues']))
        self.assertNotIn('Client',str(result))

    def test_changed_layout_fails_instead_of_importing_wrong_rates(self):
        data=self.fixture()
        data[0][13][0]='Moved setting'
        with self.assertRaisesRegex(ValueError,'Layout Config cambiato'):
            exporter.build_export(*data,'2026-11-30')

if __name__=='__main__':unittest.main()
